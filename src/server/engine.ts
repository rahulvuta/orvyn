import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Agent, Approval, Change, LiveMessage, LogEvent, Project, Provider, State, Status, Usage } from '../shared/types.ts';
import type { Adapter, AgentEvent, Ask, Session } from './adapters/adapter.ts';
import { canMove } from './status.ts';
import { addWorktree, commitAll, diff, git, isDirty, merge, removeIfUnchanged, repoRoot, runSetup, target, unresolved } from './worktrees.ts';

/** A problem to show the user as it is, not a fault in Orvyn. */
export class UserError extends Error {}

type Row = Record<string, any>;
type Decision = { allow: boolean; note?: string };
type Turn = { abort: AbortController; started: Promise<void>; begun: boolean };

const firstLine = (s: string) => s.trim().split('\n')[0].slice(0, 160);
export const redact = (s: string) => s.replace(/\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[\w-]{10,})/g, '[hidden key]');

const toAgent = (r: Row): Agent => ({
  id: r.id, name: r.name, provider: r.provider, model: r.model, task: r.task, status: r.status, activity: r.activity,
  branch: r.branch, base: r.base, worktree: r.worktree, x: r.x, y: r.y,
  usage: r.input === null ? null : { input: r.input, cached: r.cached, output: r.output },
});
const toApproval = (r: Row): Approval => ({ id: r.id, agentId: r.agent, kind: r.kind, action: r.action, cwd: r.cwd, reason: r.reason, state: r.state });
const toChange = (r: Row): Change => ({ id: r.id, agentId: r.agent, summary: r.summary, base: r.base, head: r.head, state: r.state, review: r.review, detail: r.detail, at: r.at });
const toEvent = (r: Row): LogEvent => ({ id: r.id, agentId: r.agent, type: r.type, at: r.at, data: JSON.parse(r.data) });

/** Owns agents. Nothing changes status except `move`, which also writes the event the screen is drawn from. */
export class Engine {
  /** Called when the project or its commands change. */
  onProject = () => {};
  /** What Orvyn adds to the first message of a new agent. */
  firstMessage = async (_: Agent) => '';
  private sessions = new Map<string, Session>();
  private turns = new Map<string, Turn>();
  private asking = new Map<string, { agentId: string; answer(d: Decision): void }>();
  private listeners = new Set<(m: LiveMessage) => void>();
  private db: DatabaseSync;
  private home: string;
  private adapters: Record<Provider, Adapter>;
  private maxRunning: number;

  constructor(o: { db: DatabaseSync; home: string; adapters: Record<Provider, Adapter>; maxRunning?: number }) {
    this.db = o.db; this.home = o.home; this.adapters = o.adapters; this.maxRunning = o.maxRunning ?? 4;
    this.recover();
  }

  // --- reading ---

  subscribe(listener: (m: LiveMessage) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  project(): Project | null {
    const r = this.db.prepare('SELECT * FROM projects ORDER BY opened_at DESC LIMIT 1').get() as Row | undefined;
    return r ? { path: r.path, name: basename(r.path), setupCommand: r.setup_command, checkCommand: r.check_command } : null;
  }

  async state(): Promise<State> {
    const project = this.project();
    const dirty = project ? await isDirty(project.path).catch(() => false) : false;
    const agents = this.db.prepare('SELECT * FROM agents WHERE project = ? ORDER BY rowid').all(project?.path ?? '') as Row[];
    const approvals = this.db.prepare("SELECT p.* FROM approvals p JOIN agents a ON a.id = p.agent WHERE a.project = ? AND p.state = 'pending' ORDER BY p.rowid").all(project?.path ?? '') as Row[];
    const changes = this.db.prepare("SELECT c.* FROM changes c JOIN agents a ON a.id = c.agent WHERE a.project = ? AND c.state <> 'replaced' ORDER BY c.id").all(project?.path ?? '') as Row[];
    const last = this.db.prepare('SELECT max(id) AS id FROM events').get() as Row;
    return { project, dirty, agents: agents.map(toAgent), approvals: approvals.map(toApproval), changes: changes.map(toChange), target: await this.target(), lastEvent: last.id ?? 0 };
  }

  private async target() {
    const project = this.project();
    if (!project) return null;
    const t = await target(project.path).catch(() => null);
    return t && { commit: t.commit, landed: t.landed, behind: t.behind };
  }

  agent(id: string): Agent { return toAgent(this.row(id)); }

  history(agentId: string) {
    this.row(agentId);
    return (this.db.prepare('SELECT * FROM events WHERE agent = ? ORDER BY id').all(agentId) as Row[]).map(toEvent);
  }

  /** Events a returning browser missed, for the open project. */
  since(id: number): LiveMessage[] {
    const rows = this.db.prepare('SELECT e.* FROM events e JOIN agents a ON a.id = e.agent WHERE e.id > ? AND a.project = ? ORDER BY e.id').all(id, this.project()?.path ?? '') as Row[];
    return rows.map((r) => this.live(toEvent(r)));
  }

  async changes(agentId: string) {
    const a = this.row(agentId);
    return a.worktree && existsSync(a.worktree) ? diff(a.worktree, a.base) : '';
  }

  // --- commands ---

  async openProject(path: string, setupCommand: string, checkCommand = '') {
    const root = await repoRoot(path.trim()).catch((e) => { throw new UserError(e.message); });
    if (root !== this.project()?.path && (this.turns.size || this.db.prepare("SELECT 1 FROM agents WHERE status = 'queued'").get()))
      throw new UserError('Agents are still working in the current repository. Stop them before opening another.');
    if (root !== this.project()?.path) { for (const s of this.sessions.values()) s.close(); this.sessions.clear(); }
    this.db.prepare('INSERT INTO projects (path, setup_command, opened_at, check_command) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET setup_command = excluded.setup_command, check_command = excluded.check_command, opened_at = excluded.opened_at').run(root, setupCommand.trim(), Date.now(), checkCommand.trim());
    this.onProject();
  }

  async createAgent(o: { provider: Provider; model: string; task: string }) {
    const project = this.project();
    if (!project) throw new UserError('Open a repository first.');
    if (!o.task.trim()) throw new UserError('Describe the task first.');
    const { commit: base } = await target(project.path).catch((e) => { throw new UserError(e.message); });
    const count = (this.db.prepare('SELECT count(*) AS n FROM agents WHERE project = ? AND provider = ?').get(project.path, o.provider) as Row).n + 1;
    const total = (this.db.prepare('SELECT count(*) AS n FROM agents WHERE project = ?').get(project.path) as Row).n;
    const id = randomUUID();
    const name = `${o.provider === 'claude' ? 'Claude' : 'Codex'} ${count}`;
    this.db.prepare("INSERT INTO agents (id, project, name, provider, model, task, status, activity, branch, base, x, y) VALUES (?, ?, ?, ?, ?, ?, 'queued', 'Waiting for a free slot', ?, ?, ?, ?)")
      .run(id, project.path, name, o.provider, o.model, o.task.trim(), `orvyn/${o.provider}-${count}-${randomBytes(3).toString('hex')}`, base, 40 + (total % 3) * 320, 40 + Math.floor(total / 3) * 200);
    this.addMessage(id, o.task.trim());
    this.pump();
    return id;
  }

  /** Delivered now if the agent is free, otherwise together with other waiting messages when its turn ends. */
  message(agentId: string, text: string) {
    const a = this.row(agentId);
    if (!text.trim()) throw new UserError('The message is empty.');
    if (a.status === 'canceled') throw new UserError('This agent was stopped. Start a new one.');
    this.addMessage(agentId, text.trim());
    if (!this.turns.has(agentId) && a.status !== 'queued') { this.move(agentId, 'queued', 'Waiting for a free slot'); this.pump(); }
  }

  /** A message from Orvyn itself. `bringIn` is merged into the worktree first, between turns, so the agent sees that code. */
  tell(agentId: string, text: string, bringIn?: string) {
    const a = this.row(agentId);
    if (a.status === 'canceled') throw new UserError('This agent was stopped, so it cannot fix the change.');
    if (bringIn) this.patch(agentId, { bring_in: bringIn });
    this.addMessage(agentId, text, 'Orvyn');
    if (!this.turns.has(agentId) && a.status !== 'queued') { this.move(agentId, 'queued', 'Waiting for a free slot'); this.pump(); }
  }

  async interrupt(agentId: string) {
    this.row(agentId);
    const session = this.sessions.get(agentId);
    if (!this.turns.get(agentId)?.begun || !session) throw new UserError('There is no turn to interrupt.');
    await session.interrupt();
  }

  /** Ends the agent for good. Its worktree stays if it holds any change. */
  stop(agentId: string) {
    const a = this.row(agentId);
    if (a.status === 'canceled') return;
    const turn = this.turns.get(agentId);
    turn?.abort.abort();
    this.turns.delete(agentId);
    this.sessions.get(agentId)?.close();
    this.sessions.delete(agentId);
    this.expire(agentId);
    this.move(agentId, 'canceled', 'Stopped by you');
    this.pump();
    void (async () => {
      await turn?.started;
      const { worktree, project, branch, base } = this.row(agentId);
      if (worktree && await removeIfUnchanged(project, worktree, branch, base)) this.log(agentId, 'status', { to: 'canceled', detail: 'Stopped by you. Its empty worktree was removed.' }, { worktree: null });
    })().catch((e) => console.error('Kept the worktree, cleanup failed:', e.message));
  }

  place(agentId: string, x: number, y: number) {
    this.row(agentId);
    this.db.prepare('UPDATE agents SET x = ?, y = ? WHERE id = ?').run(x, y, agentId);
  }

  /** Applies to exactly one request, once. */
  decide(approvalId: string, d: Decision) {
    const waiting = this.asking.get(approvalId);
    if (!waiting || !this.settle(approvalId, d.allow ? 'allowed' : 'declined', d)) throw new UserError('That request is no longer open.');
    const more = [...this.asking.values()].some((a) => a.agentId === waiting.agentId);
    if (!more && this.row(waiting.agentId).status === 'waiting') this.move(waiting.agentId, 'running', d.allow ? 'Continuing' : 'Continuing without it');
  }

  /** Commits the agent's work and hands it in. Handing in again replaces what has not landed. */
  async submitChange(agentId: string, summary: string): Promise<Change> {
    const a = this.row(agentId);
    if (!summary.trim()) throw new UserError('Say what the change does.');
    if (!a.worktree || await diff(a.worktree, a.base) === '') throw new UserError('There is nothing to submit yet.');
    const marked = await unresolved(a.worktree);
    if (marked.length) throw new UserError(`Resolve the conflict markers first: ${marked.join(', ')}`);
    const commit = await commitAll(a.worktree, summary.trim());
    const old = this.db.prepare("SELECT * FROM changes WHERE agent = ? AND state NOT IN ('landed', 'canceled', 'replaced') ORDER BY id DESC").all(agentId) as Row[];
    if (old.some((c) => c.head === commit && c.state !== 'blocked')) throw new UserError('This work was already submitted.');
    for (const c of old) this.setChange(c.id, { state: 'replaced' });
    const id = Number(this.db.prepare('INSERT INTO changes (agent, summary, base, head, at) VALUES (?, ?, ?, ?, ?)').run(agentId, summary.trim(), a.base, commit, Date.now()).lastInsertRowid);
    this.log(agentId, 'change', { id, state: 'submitted', detail: summary.trim() });
    return this.change(id);
  }

  change(id: number): Change {
    const r = this.db.prepare('SELECT * FROM changes WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new UserError('That change does not exist.');
    return toChange(r);
  }

  /** The one place a change moves on. The queue passes `state`, review passes `review`. */
  setChange(id: number, to: { state?: Change['state']; review?: Change['review'] }, detail = '') {
    const now = { ...this.change(id), ...to };
    this.db.prepare('UPDATE changes SET state = ?, review = ?, detail = ?, at = ? WHERE id = ?').run(now.state, now.review, detail, Date.now(), id);
    // What landed is no longer the agent's own difference.
    if (to.state === 'landed') this.patch(now.agentId, { base: now.head });
    this.log(now.agentId, 'change', { id, ...to, detail });
  }

  close() { for (const s of this.sessions.values()) s.close(); this.sessions.clear(); }

  // --- running turns ---

  private pump() {
    const queued = this.db.prepare("SELECT id FROM agents WHERE status = 'queued' ORDER BY (SELECT max(id) FROM messages WHERE agent = agents.id)").all() as Row[];
    for (const { id } of queued) {
      if (this.turns.size >= this.maxRunning) return;
      const turn: Turn = { abort: new AbortController(), started: Promise.resolve(), begun: false };
      this.turns.set(id, turn);
      this.move(id, 'running', 'Working');
      turn.started = this.begin(id, turn).catch((e) => {
        if (this.turns.get(id) === turn) this.endTurn(id, 'failed', e.message);
      });
    }
  }

  private async begin(id: string, turn: Turn) {
    const { signal } = turn.abort;
    let a = this.row(id);
    if (!a.worktree) {
      const path = join(this.home, 'worktrees', id);
      await addWorktree(a.project, path, a.branch, a.base);
      const setup = this.project()?.setupCommand;
      if (setup) {
        this.log(id, 'status', { to: 'running', detail: `Setting up: ${setup}` }, { activity: `Setting up: ${setup}` });
        try { await runSetup(setup, path, signal); } catch (e) {
          await git(a.project, ['worktree', 'remove', '--force', path]);
          await git(a.project, ['branch', '-D', a.branch]);
          throw e;
        }
      }
      this.db.prepare('UPDATE agents SET worktree = ? WHERE id = ?').run(path, id);
      a = this.row(id);
    }
    if (signal.aborted) return;
    if (!existsSync(a.worktree)) throw new Error(`Its worktree is missing: ${a.worktree}`);
    if (a.bring_in) {
      await commitAll(a.worktree, 'Work in progress');
      await merge(a.worktree, a.bring_in, 'Bring in the landed code');
      this.patch(id, { base: a.bring_in, bring_in: null });
    }
    const context = a.session ? '' : await this.firstMessage(toAgent(a));
    if (signal.aborted) return;
    let session = this.sessions.get(id);
    if (!session) {
      session = await this.connect(a);
      if (signal.aborted) return session.close();
      this.sessions.set(id, session);
    }
    const waiting = this.db.prepare('SELECT id, body FROM messages WHERE agent = ? AND delivered_at IS NULL ORDER BY id').all(id) as Row[];
    // Marked first: after a crash a message may go unanswered, but it can never run twice.
    for (const m of waiting) this.db.prepare('UPDATE messages SET delivered_at = ? WHERE id = ?').run(Date.now(), m.id);
    turn.begun = true;
    await session.send([...waiting.map((m) => m.body), context].filter(Boolean).join('\n\n'));
  }

  private async connect(a: Row) {
    let session: Session | undefined;
    let closed = false;
    // Late events from a session that was stopped or replaced are ignored.
    const current = () => !closed && (session ? this.sessions.get(a.id) === session : this.turns.has(a.id));
    session = await this.adapters[a.provider as Provider].open({
      cwd: a.worktree, model: a.model, resumeId: a.session ?? undefined,
      onEvent: (e) => {
        if (!current()) return;
        if (e.type === 'closed') closed = true;
        this.receive(a.id, e);
      },
      onApproval: async (ask) => current() && this.turns.has(a.id) ? this.ask(a.id, ask) : { allow: false },
    });
    return session;
  }

  private receive(id: string, e: AgentEvent) {
    switch (e.type) {
      case 'session': this.db.prepare('UPDATE agents SET session = ? WHERE id = ?').run(e.id, id); break;
      case 'delta': for (const l of this.listeners) l({ kind: 'delta', agentId: id, text: e.text }); break;
      case 'text': this.log(id, 'text', { text: e.text }, { activity: firstLine(e.text) }); break;
      case 'tool': {
        const { status, worktree } = this.row(id);
        const summary = e.summary.replaceAll(`${worktree}/`, '');
        this.log(id, 'tool', { id: e.id, summary, state: e.state, output: e.output?.slice(-4000) }, status === 'running' ? { activity: firstLine(summary) } : {});
        break;
      }
      case 'usage': {
        const { input, cached, output } = this.row(id);
        const total: Usage = { input: (input ?? 0) + e.usage.input, cached: (cached ?? 0) + e.usage.cached, output: (output ?? 0) + e.usage.output };
        this.log(id, 'usage', { ...e.usage }, total);
        break;
      }
      case 'turn_ended': if (this.turns.has(id)) this.endTurn(id, e.outcome, e.error); break;
      case 'closed':
        this.sessions.delete(id);
        if (!this.turns.delete(id)) break; // idle: the next message opens the session again
        this.expire(id);
        this.move(id, 'disconnected', `${e.reason} Send a message to continue where it left off.`);
        this.pump();
    }
  }

  private endTurn(id: string, outcome: 'completed' | 'interrupted' | 'failed', error?: string) {
    this.turns.delete(id);
    this.expire(id);
    if (outcome === 'completed') this.move(id, 'completed');
    else if (outcome === 'interrupted') this.move(id, 'waiting', 'Interrupted. Send a message to continue.');
    else this.move(id, 'failed', error ?? 'The turn failed without an explanation.');
    if (outcome !== 'failed' && this.db.prepare('SELECT 1 FROM messages WHERE agent = ? AND delivered_at IS NULL').get(id)) this.move(id, 'queued', 'Waiting for a free slot');
    this.pump();
  }

  // --- approvals ---

  private ask(agentId: string, ask: Ask) {
    const id = randomUUID();
    this.db.prepare("INSERT INTO approvals (id, agent, kind, action, cwd, reason, state) VALUES (?, ?, ?, ?, ?, ?, 'pending')").run(id, agentId, ask.kind, ask.action, ask.cwd, ask.reason);
    const answer = new Promise<Decision>((ok) => this.asking.set(id, { agentId, answer: ok }));
    if (this.row(agentId).status === 'running') this.move(agentId, 'waiting', 'Needs your approval');
    this.log(agentId, 'approval', { id, action: ask.action, state: 'pending' });
    return answer;
  }

  private settle(id: string, state: Approval['state'], d: Decision) {
    const done = this.db.prepare("UPDATE approvals SET state = ?, decided_at = ? WHERE id = ? AND state = 'pending'").run(state, Date.now(), id).changes === 1;
    if (!done) return false;
    const a = this.approval(id);
    this.log(a.agentId, 'approval', { id, action: a.action, state, note: d.note });
    this.asking.get(id)?.answer(d);
    this.asking.delete(id);
    return true;
  }

  private expire(agentId: string) {
    const open = this.db.prepare("SELECT id FROM approvals WHERE agent = ? AND state = 'pending'").all(agentId) as Row[];
    for (const { id } of open) this.settle(id, 'expired', { allow: false, note: 'The request expired.' });
  }

  // --- storage ---

  /** After a restart nothing is replayed: the user decides what continues. */
  private recover() {
    const live = this.db.prepare("SELECT DISTINCT a.id, a.status FROM agents a LEFT JOIN approvals p ON p.agent = a.id AND p.state = 'pending' WHERE a.status IN ('queued', 'running', 'waiting') OR p.id IS NOT NULL").all() as Row[];
    for (const { id, status } of live) {
      this.expire(id);
      if (canMove(status, 'disconnected')) this.move(id, 'disconnected', 'Orvyn was closed. Send a message to continue where it left off.');
    }
  }

  private row(id: string): Row {
    const r = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new UserError('That agent does not exist.');
    return r;
  }

  private approval(id: string) { return toApproval(this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as Row); }

  private addMessage(agentId: string, body: string, from?: string) {
    this.db.prepare('INSERT INTO messages (agent, body) VALUES (?, ?)').run(agentId, body);
    this.log(agentId, 'user', { text: body, from });
  }

  private move(id: string, to: Status, detail?: string) {
    const from = this.row(id).status as Status;
    if (!canMove(from, to)) throw new Error(`An agent cannot go from ${from} to ${to}.`);
    this.log(id, 'status', { from, to, detail }, { status: to, ...(detail ? { activity: firstLine(detail) } : {}) });
  }

  private patch(id: string, fields: Row) {
    const keys = Object.keys(fields);
    if (keys.length) this.db.prepare(`UPDATE agents SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), id);
  }

  /** Saves the event and the change it describes together, then tells every open browser. */
  private log(agentId: string, type: LogEvent['type'], data: Row, change: Row = {}) {
    const at = Date.now();
    const text = redact(JSON.stringify(data));
    this.db.exec('BEGIN');
    let id: number;
    try {
      this.patch(agentId, change);
      id = Number(this.db.prepare('INSERT INTO events (agent, type, at, data) VALUES (?, ?, ?, ?)').run(agentId, type, at, text).lastInsertRowid);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    const message = this.live({ id, agentId, type, at, data: JSON.parse(text) });
    for (const l of this.listeners) l(message);
  }

  private live(event: LogEvent): LiveMessage {
    return { kind: 'event', event, agent: toAgent(this.row(event.agentId)), ...(event.type === 'approval' ? { approval: this.approval(event.data.id) } : {}), ...(event.type === 'change' ? { change: this.change(event.data.id) } : {}) };
  }
}
