import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Agent, Approval, Change, Link, LiveMessage, LogEvent, Project, Provider, Role, State, Status, Usage } from '../shared/types.ts';
import { spent } from '../shared/budget.ts';
import { headline } from '../shared/title.ts';
import type { Adapter, AgentEvent, Ask, OpenOptions, Session } from './adapters/adapter.ts';
import type { Stated } from './assumptions.ts';
import type { Assumption, Overlap, Preview } from '../shared/impact.ts';
import type { Plan } from '../shared/plan.ts';
import { asData } from './data.ts';
import { canMove } from './status.ts';
import { Loop } from './stuck.ts';
import { changeWorktrees, addWorktree, commitAll, diff, git, isDirty, merge, removeIfUnchanged, repoRoot, runSetup, target, unresolved, withBoth } from './worktrees.ts';

/** A problem to show the user as it is, not a fault in Orvyn. */
export class UserError extends Error {}

type Row = Record<string, any>;
type Decision = { allow: boolean; note?: string };
/** `cut` says why Orvyn interrupted it, and `nudge` what the agent hears so that it goes on by itself. */
type Turn = { abort: AbortController; started: Promise<void>; begun: boolean; steps: number; spending?: Usage; loop: Loop; cut?: string; nudge?: string; byUser?: boolean };

/** Who wrote a message. No sender means the user. */
type From = { id: string; name: string; kind?: string; replyTo?: number; hops: number };

/** How many messages may lead to one another between agents before the user has to say something. */
const MAX_HOPS = 6;
/** How many tools an agent may use in one turn, so that one stuck in a loop cannot use up the plan unnoticed. */
const MAX_STEPS = 200;
/** Long enough that an agent you are talking to never has to start again. */
const SLEEP_MS = 5 * 60_000;

/** The start of what an agent shows while it waits for more tokens. */
const HELD = /^Reached (its|the plan's) budget/;

/** Null means no limit. */
export const asBudget = (v: unknown): number | null => { if (v === null || (Number.isSafeInteger(v) && (v as number) > 0)) return v as number | null; throw new UserError('Give the budget as a whole number of tokens.'); };

const firstLine = (s: string) => s.trim().split('\n')[0].slice(0, 160);
export const redact = (s: string) => s.replace(/\b(sk-[\w-]{16,}|gh[pousr]_\w{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[\w-]{10,})/g, '[hidden key]');

const toAgent = (r: Row): Agent => ({
  id: r.id, name: r.name, role: r.role_name, roleId: r.role, roleVersion: r.role_version, access: r.access, provider: r.provider, model: r.model, chosen: r.chosen, task: r.task, title: r.title || headline(r.task), status: r.status, activity: r.activity,
  branch: r.branch, base: r.base, worktree: r.worktree, x: r.x, y: r.y,
  usage: r.input === null ? null : { input: r.input, cached: r.cached, output: r.output }, budget: r.budget,
});
const toApproval = (r: Row): Approval => ({ id: r.id, agentId: r.agent, kind: r.kind, action: r.action, cwd: r.cwd, reason: r.reason, state: r.state });
const toChange = (r: Row): Omit<Change, 'impact'> => ({ id: r.id, agentId: r.agent, summary: r.summary, base: r.base, head: r.head, state: r.state, review: r.review, detail: r.detail, at: r.at });
const toEvent = (r: Row): LogEvent => ({ id: r.id, agentId: r.agent, type: r.type, at: r.at, data: JSON.parse(r.data) });

/** Owns agents. Nothing changes status except `move`, which also writes the event the screen is drawn from. */
export class Engine {
  /** Called when the project or its commands change. */
  onProject = () => {};
  /** The agents are recordings, which the screen says. */
  demo = false;
  plans: () => Plan[] = () => [];
  /** Where the unlanded work of two agents meets right now. */
  overlaps: () => Overlap[] = () => [];
  /** How the unlanded work of two agents does when it is combined and tested. */
  previews: () => Preview[] = () => [];
  /** What one agent says its code needs from code another is changing, and whether that still holds. */
  assumptions: () => Assumption[] = () => [];
  /** What the tool `state_assumption` does, set by whoever can run such a test. */
  assume: (a: Agent, stated: Stated) => Promise<string> = async () => { throw new UserError('Orvyn cannot run such a test here, so go on without it.'); };
  /** Whether its role gives it this tool of Orvyn's. */
  allows: (a: Agent, tool: string) => boolean = () => false;
  /** Added to the answer of a tool that is about the agent's own edits. */
  aside: (a: Agent) => string = () => '';
  /** What a change is predicted to affect, in a few words. */
  impact: (change: number) => string = () => '';
  /** Why an agent may not go on, if its plan has used up its tokens. */
  planOver: (id: string) => string | undefined = () => undefined;
  /** What an agent's role adds when its session opens. */
  equip: (a: Agent) => Pick<OpenOptions, 'instructions' | 'mcp' | 'outside'> = () => ({ instructions: '' });
  /** Put in front of the messages of a turn. Empty when there is nothing new to say. */
  brief: (a: Agent) => string = () => '';
  /** Whether a change handed in now has to wait for a review. */
  review: () => 'none' | 'pending' = () => 'none';
  /** Idle agents that an answer from another agent may wake. */
  private expecting = new Set<string>();
  /** Agents already told once that they go in circles, until you write or they get another task. */
  private nudged = new Set<string>();
  /** What Orvyn adds to the first message of a new agent. */
  firstMessage = async (_: Agent) => '';
  private sessions = new Map<string, Session>();
  /** When each idle agent falls asleep. */
  private naps = new Map<string, NodeJS.Timeout>();
  private sleep: number;
  private turns = new Map<string, Turn>();
  private asking = new Map<string, { agentId: string; answer(d: Decision): void }>();
  private listeners = new Set<(m: LiveMessage) => void>();
  private db: DatabaseSync;
  private home: string;
  private adapters: Record<Provider, Adapter>;

  constructor(o: { db: DatabaseSync; home: string; adapters: Record<Provider, Adapter>; /** How long an agent may be idle before its program ends. */ sleep?: number }) {
    this.db = o.db; this.home = o.home; this.adapters = o.adapters; this.sleep = o.sleep ?? SLEEP_MS;
    this.recover();
  }

  // --- reading ---

  subscribe(listener: (m: LiveMessage) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  announce(m: LiveMessage) { for (const l of this.listeners) l(m); }

  project(): Project | null {
    const r = this.db.prepare('SELECT * FROM projects ORDER BY opened_at DESC LIMIT 1').get() as Row | undefined;
    return r ? { path: r.path, name: basename(r.path), setupCommand: r.setup_command, checkCommand: r.check_command } : null;
  }

  async state(): Promise<State> {
    const project = this.project();
    const dirty = project ? await isDirty(project.path).catch(() => false) : false;
    const links = this.db.prepare(`SELECT DISTINCT e.agent AS "from", json_extract(e.data, '$.toId') AS "to", e.type AS kind
      FROM events e JOIN agents a ON a.id = e.agent WHERE a.project = ? AND e.type IN ('message', 'review')`).all(project?.path ?? '') as Row[];
    const approvals = this.db.prepare("SELECT p.* FROM approvals p JOIN agents a ON a.id = p.agent WHERE a.project = ? AND p.state = 'pending' ORDER BY p.rowid").all(project?.path ?? '') as Row[];
    const changes = this.db.prepare("SELECT c.* FROM changes c JOIN agents a ON a.id = c.agent WHERE a.project = ? AND c.state <> 'replaced' ORDER BY c.id").all(project?.path ?? '') as Row[];
    const last = this.db.prepare('SELECT max(id) AS id FROM events').get() as Row;
    return { project, dirty, agents: this.agents(), approvals: approvals.map(toApproval), changes: changes.map((c) => this.whole(c)), links: links.map((l) => ({ ...l }) as Link), plans: this.plans(), overlaps: this.overlaps(), previews: this.previews(), assumptions: this.assumptions(), target: await this.target(), lastEvent: last.id ?? 0, ...(this.demo && { demo: true }) };
  }

  private async target() {
    const project = this.project();
    if (!project) return null;
    const t = await target(project.path).catch(() => null);
    return t && { commit: t.commit, landed: t.landed, behind: t.behind };
  }

  agent(id: string): Agent { return toAgent(this.row(id)); }

  /** Everyone in the open project, oldest first. */
  agents(): Agent[] { return (this.db.prepare('SELECT * FROM agents WHERE project = ? ORDER BY rowid').all(this.project()?.path ?? '') as Row[]).map(toAgent); }

  /** True during its turn. */
  working(id: string) { return this.turns.has(id); }

  /** Tokens it has used that count towards a budget, with what is known of a turn that still runs. */
  spent(id: string) { return spent(this.agent(id).usage) + spent(this.turns.get(id)?.spending); }

  /** Why it may not start a turn: a token budget is used up. */
  over(id: string): string | undefined {
    const { budget } = this.agent(id);
    return budget !== null && this.spent(id) >= budget ? `Reached its budget of ${budget.toLocaleString('en-US')} tokens. Add more to let it go on.` : this.planOver(id);
  }

  expects(id: string) { return this.expecting.has(id); }

  lastChange(agentId: string): Change | undefined {
    const r = this.db.prepare("SELECT * FROM changes WHERE agent = ? AND state <> 'replaced' ORDER BY id DESC LIMIT 1").get(agentId) as Row | undefined;
    return r && this.whole(r);
  }

  /** Whether work of its has landed since you last wrote to it, or since it started. */
  delivered(agentId: string) {
    return !!this.db.prepare(`SELECT 1 FROM events WHERE agent = ?1 AND type = 'change' AND data ->> 'state' = 'landed'
      AND id > coalesce((SELECT max(id) FROM events WHERE agent = ?1 AND type = 'user' AND data ->> 'from' IS NULL), 0)`).get(agentId);
  }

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

  async openProject(path: string, setupCommand?: string, checkCommand?: string) {
    const root = await repoRoot(path.trim()).catch((e) => { throw new UserError(e.message); });
    // Another repository would keep branches and worktree entries after the demo's folder is deleted.
    if (this.demo && this.project() && root !== this.project()!.path) throw new UserError('The demo keeps to its own shop. To open your repository, run Orvyn with npm start.');
    if (root !== this.project()?.path && (this.turns.size || this.db.prepare("SELECT 1 FROM agents WHERE status = 'queued'").get()))
      throw new UserError('Agents are still working in the current repository. Stop them before opening another.');
    if (root !== this.project()?.path) { for (const s of this.sessions.values()) s.close(); this.sessions.clear(); }
    // File > Open Folder sends only the path: a known repository keeps its commands.
    const saved = this.db.prepare('SELECT setup_command, check_command FROM projects WHERE path = ?').get(root) as Row | undefined;
    this.db.prepare('INSERT INTO projects (path, setup_command, opened_at, check_command) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET setup_command = excluded.setup_command, check_command = excluded.check_command, opened_at = excluded.opened_at').run(root, String(setupCommand ?? saved?.setup_command ?? '').trim(), Date.now(), String(checkCommand ?? saved?.check_command ?? '').trim());
    this.onProject();
  }

  /** `message` is what it is told, if that is more than its task. `base` is the commit it starts from. `near` puts its card below another, `at` exactly there. */
  ownsSession(provider: Provider, session: string) {
    return !!this.db.prepare('SELECT 1 FROM agents WHERE provider = ? AND session = ?').get(provider, session);
  }

  async createAgent(o: { forkId?: string; provider: Provider; model: string; task: string; role?: Pick<Role, 'id' | 'version' | 'name' | 'access'>; message?: string; base?: string; near?: string; at?: { x: number; y: number }; /** Why Auto took this model. */ chosen?: string; budget?: number | null }) {
    const project = this.project();
    if (!project) throw new UserError('Open a repository first.');
    if (!o.task.trim()) throw new UserError('Describe the task first.');
    const role = o.role ?? { id: 'worker', version: 1, name: 'Worker', access: 'write' };
    const base = o.base ?? (await target(project.path).catch((e) => { throw new UserError(e.message); })).commit;
    if (this.project()?.path !== project.path) throw new UserError('The project changed.');
    let count = (this.db.prepare('SELECT count(*) AS n FROM agents WHERE project = ? AND provider = ?').get(project.path, o.provider) as Row).n + 1;
    const kind = o.provider === 'claude' ? 'Claude' : 'Codex';
    const names = new Set(this.agents().map((a) => a.name.toLowerCase()));
    while (names.has(`${kind} ${count}`.toLowerCase())) count++; // you may have given that name to another agent
    const { x, y } = o.at ?? this.freeSpot(o.near);
    const id = randomUUID();
    const name = `${kind} ${count}`;
    this.db.prepare("INSERT INTO agents (id, project, name, provider, model, task, status, activity, branch, base, x, y, role, role_version, role_name, access, fork_source, title, chosen, budget) VALUES (?, ?, ?, ?, ?, ?, 'queued', 'Starting', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, project.path, name, o.provider, o.model, o.task.trim(), `orvyn/${o.provider}-${count}-${randomBytes(3).toString('hex')}`, base, x, y, role.id, role.version, role.name, role.access, o.forkId ?? null, headline(o.task), o.chosen ?? '', o.budget ?? null);
    this.log(id, 'task', { text: o.task.trim(), ...(!o.message && { typed: true }) });
    if (o.chosen) this.log(id, 'status', { to: 'queued', detail: `Auto: ${o.chosen}` });
    this.addMessage(id, o.message ?? o.task.trim(), o.message ? this.orvyn(id) : undefined);
    this.pump();
    return id;
  }

  /** The first place on the canvas where a new card covers no other. */
  private freeSpot(near?: string) {
    const cards = this.agents();
    const free = (x: number, y: number) => !cards.some((c) => Math.abs(c.x - x) < 300 && Math.abs(c.y - y) < 150);
    if (near) { const { x, y } = this.agent(near); if (free(x, y + 200)) return { x, y: y + 200 }; }
    for (let n = 0; ; n++) { const x = 40 + (n % 3) * 380, y = 40 + Math.floor(n / 3) * 200; if (free(x, y)) return { x, y }; }
  }

  /** Delivered now if the agent is free, otherwise together with other waiting messages when its turn ends. Refused without tokens left, so that you choose: writing never raises a budget by itself. */
  message(agentId: string, text: string) {
    const a = this.row(agentId);
    if (!text.trim()) throw new UserError('The message is empty.');
    if (a.status === 'canceled') throw new UserError('This agent was stopped. Start a new one.');
    const over = this.over(agentId);
    if (over) throw new UserError(`Not sent. ${over}`);
    this.nudged.delete(agentId);
    this.addMessage(agentId, text.trim());
    this.wake(a);
  }

  /** A message from Orvyn itself. `bringIn` is merged into the worktree first, between turns, so the agent sees that code. Without `wake` it reads this whenever its next turn starts. */
  tell(agentId: string, text: string, bringIn?: string, wake = true) {
    const a = this.row(agentId);
    if (a.status === 'canceled') throw new UserError('This agent was stopped, so it cannot fix the change.');
    if (bringIn) this.patch(agentId, { bring_in: bringIn });
    this.addMessage(agentId, text, this.orvyn(agentId), !wake);
    if (wake) this.wake(a);
  }

  /** Starts a turn for an agent that is not in one. Without tokens left `pump` makes it wait, and one that already does stays as it is. */
  private wake(a: Row) {
    if (this.turns.has(a.id) || a.status === 'queued' || (this.held(a) && this.over(a.id))) return;
    this.move(a.id, 'queued', 'Starting');
    this.pump();
  }

  private held(a: Row) { return a.status === 'waiting' && HELD.test(a.activity); }

  /** Sets, changes or removes its token budget. One that waited for tokens goes on if it has some again. */
  setBudget(agentId: string, budget: number | null) {
    const { status } = this.row(agentId);
    if (status === 'canceled') throw new UserError('This agent was stopped.');
    this.log(agentId, 'status', { to: status, detail: budget === null ? 'You removed its token budget' : `You set its budget to ${budget.toLocaleString('en-US')} tokens` }, { budget });
    this.check(agentId);
    this.resume(agentId);
  }

  /** Interrupts its turn if there are no tokens left for it. */
  check(agentId: string) {
    const over = this.over(agentId);
    if (over) this.cut(agentId, over);
  }

  /** Lets an agent go on that waited for tokens and nothing else. */
  resume(agentId: string) {
    if (this.held(this.row(agentId)) && !this.over(agentId)) this.tell(agentId, 'You were stopped because your token budget was used up. The user gave you more. Go on where you left off.');
  }

  /** Gives an idle agent its next task, on top of `base`. */
  assign(agentId: string, task: string, message: string, base: string) {
    this.nudged.delete(agentId);
    this.log(agentId, 'task', { text: task }, { task, title: headline(task) });
    this.tell(agentId, message, base);
  }

  /** A message from one agent to another. It starts a turn only if the receiver is done or waiting for an answer: what you paused stays paused. */
  relay(fromId: string, toId: string, text: string, kind: string, replyTo?: number): number {
    const from = this.row(fromId), to = this.row(toId);
    if (to.status === 'canceled') throw new UserError(`${to.name} was stopped.`);
    if (replyTo !== undefined && !this.db.prepare('SELECT 1 FROM messages WHERE id = ? AND sender = ? AND agent = ?').get(replyTo, toId, fromId)) throw new UserError(`Message ${replyTo} is not one that ${to.name} sent you.`);
    const hops = this.hops(fromId) + 1;
    if (hops > MAX_HOPS) throw new UserError(`Not sent. Agents have sent ${MAX_HOPS} messages in a row without the user. If something is still open, call report_blocker, or say it in your reply if you do not have that tool. Then end your turn.`);
    const id = this.addMessage(toId, text, { id: fromId, name: from.name, kind, replyTo, hops });
    this.log(fromId, 'message', { id, toId, to: to.name, text, kind, replyTo });
    if (!this.turns.has(toId) && (['completed', 'blocked'].includes(to.status) || this.expecting.has(toId))) { this.move(toId, 'queued', 'Starting'); this.pump(); }
    return id;
  }

  /** Corrects what an idle agent is shown as. */
  mark(agentId: string, to: 'blocked' | 'waiting' | 'completed', detail: string) {
    this.move(agentId, to, detail);
    if (to === 'waiting') this.expecting.add(agentId);
  }

  /** Writes down something an agent did with one of Orvyn's tools. */
  record(agentId: string, type: LogEvent['type'], data: Row) { this.log(agentId, type, data); }

  async interrupt(agentId: string) {
    this.row(agentId);
    const session = this.sessions.get(agentId);
    const turn = this.turns.get(agentId);
    if (!turn?.begun || !session) throw new UserError('There is no turn to interrupt.');
    turn.byUser = true; // also if Orvyn is just interrupting it: then it must not go on by itself
    await session.interrupt();
  }

  /** Ends the agent for good. Its worktree stays if it holds any change. */
  stop(agentId: string) {
    const a = this.row(agentId);
    if (a.status === 'canceled') return;
    const turn = this.turns.get(agentId);
    turn?.abort.abort();
    this.settleUsage(agentId);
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
    if (a.access === 'read') throw new UserError('Its role is read-only, so it cannot submit changes.');
    if (!summary.trim()) throw new UserError('Say what the change does.');
    if (!a.worktree || await diff(a.worktree, a.base) === '') throw new UserError('There is nothing to submit yet.');
    const marked = await unresolved(a.worktree);
    if (marked.length) throw new UserError(`Resolve the conflict markers first: ${marked.join(', ')}`);
    const commit = await commitAll(a.worktree, summary.trim());
    const old = this.db.prepare("SELECT * FROM changes WHERE agent = ? AND state NOT IN ('landed', 'canceled', 'replaced') ORDER BY id DESC").all(agentId) as Row[];
    if (old.some((c) => c.head === commit && c.state !== 'blocked')) throw new UserError('This work was already submitted.');
    for (const c of old) this.setChange(c.id, { state: 'replaced' });
    const id = Number(this.db.prepare('INSERT INTO changes (agent, summary, base, head, at, review) VALUES (?, ?, ?, ?, ?, ?)').run(agentId, summary.trim(), a.base, commit, Date.now(), this.review()).lastInsertRowid);
    this.log(agentId, 'change', { id, state: 'submitted', detail: summary.trim() });
    return this.change(id);
  }

  private whole(r: Row): Change { return { ...toChange(r), impact: this.impact(r.id) }; }

  change(id: number): Change {
    const r = this.db.prepare('SELECT * FROM changes WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new UserError('That change does not exist.');
    return this.whole(r);
  }

  /** The one place a change moves on. The queue passes `state`, review passes `review`. */
  setChange(id: number, to: { state?: Change['state']; review?: Change['review'] }, detail = '') {
    const now = { ...this.change(id), ...to };
    this.db.prepare('UPDATE changes SET state = ?, review = ?, detail = ?, at = ? WHERE id = ?').run(now.state, now.review, detail, Date.now(), id);
    this.log(now.agentId, 'change', { id, ...to, detail });
  }

  async landed(id: number, detail: string) {
    const { agentId, head } = this.change(id);
    this.setChange(id, { state: 'landed' }, detail); // first, so that it cannot land twice
    await this.notOwn(agentId, head);
  }

  /** From now on, what this commit holds does not count as the agent's own work. Its change can land while other landed code is merged into its worktree, so neither may undo the other. */
  private async notOwn(agentId: string, commit: string) {
    for (;;) {
      const { base, project } = this.row(agentId);
      const both = await withBoth(project, base, commit).catch((e) => { console.error(e); return commit; });
      if (this.row(agentId).base === base) return this.patch(agentId, { base: both });
    }
  }

  /** A better title for what an agent works on. Its name and task stay. */
  rename(agentId: string, title: string) {
    this.patch(agentId, { title });
    this.announce({ kind: 'agent', agent: this.agent(agentId) });
  }

  /** What you call an agent. Agents write to each other by this name, so no two share it. */
  setName(agentId: string, name: string) {
    const to = name.replace(/\s+/g, ' ').trim();
    if (!to || to.length > 40) throw new UserError('Give a name of 1 to 40 characters.');
    const taken = [{ id: '', name: 'Orvyn' }, ...this.agents()].some((a) => a.id !== agentId && a.name.toLowerCase() === to.toLowerCase());
    if (taken) throw new UserError(`${to} is already taken.`);
    this.patch(agentId, { name: to });
    this.announce({ kind: 'agent', agent: this.agent(agentId) });
  }

  close() { for (const n of this.naps.values()) clearTimeout(n); for (const s of this.sessions.values()) s.close(); this.sessions.clear(); }

  // --- running turns ---

  private pump() {
    const queued = this.db.prepare("SELECT id FROM agents WHERE status = 'queued'").all() as Row[];
    for (const { id } of queued) {
      const over = this.over(id);
      if (over) { this.move(id, 'waiting', over); continue; }
      const turn: Turn = { abort: new AbortController(), started: Promise.resolve(), begun: false, steps: 0, loop: new Loop() };
      this.turns.set(id, turn);
      clearTimeout(this.naps.get(id));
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
          await changeWorktrees(a.project, ['remove', '--force', path]);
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
      const landed = a.bring_in;
      if (a.access === 'read') { // a reader looks at exactly this commit, and has no work of its own to keep
        await git(a.worktree, ['reset', '-q', '--hard', a.bring_in]);
        await git(a.worktree, ['clean', '-fdq']);
        this.patch(id, { base: landed });
      } else {
        await commitAll(a.worktree, 'Work in progress');
        await merge(a.worktree, landed, 'Bring in the landed code');
        await this.notOwn(id, landed);
      }
      if (this.row(id).bring_in === landed) this.patch(id, { bring_in: null }); // else newer code landed meanwhile
    }
    const context = a.session ? '' : await this.firstMessage(toAgent(a));
    if (signal.aborted) return;
    const over = this.over(id); // others in its plan may have used the rest meanwhile
    if (over) { this.turns.delete(id); return this.move(id, 'waiting', over); }
    let session = this.sessions.get(id);
    if (!session) {
      session = await this.connect(a);
      if (signal.aborted) return session.close();
      this.sessions.set(id, session);
    }
    const waiting = this.db.prepare('SELECT m.*, a.name, a.role_name FROM messages m LEFT JOIN agents a ON a.id = m.sender WHERE m.agent = ? AND m.delivered_at IS NULL ORDER BY m.id').all(id) as Row[];
    // Marked first: after a crash a message may go unanswered, but it can never run twice.
    const now = Date.now();
    for (const m of waiting) this.db.prepare('UPDATE messages SET delivered_at = ? WHERE id = ?').run(now, m.id);
    turn.begun = true;
    const words = waiting.map((m) => !m.name ? m.body : `${asData(`Message ${m.id} from ${m.name} (${m.role_name}), ${m.kind}${m.reply_to ? `, answering your message ${m.reply_to}` : ''}`, m.body)}${m.kind === 'request' ? `\nIt waits for your answer: send_message to "${m.name}" with reply_to ${m.id}.` : ''}`);
    await session.send([this.brief(toAgent(a)), ...words, context].filter(Boolean).join('\n\n'));
  }

  private async connect(a: Row) {
    let session: Session | undefined;
    let closed = false;
    // Late events from a session that was stopped or replaced are ignored.
    const current = () => !closed && (session ? this.sessions.get(a.id) === session : this.turns.has(a.id));
    session = await this.adapters[a.provider as Provider].open({
      cwd: a.worktree, model: a.model, resumeId: a.session ?? undefined, forkId: a.session ? undefined : a.fork_source ?? undefined, access: a.access, ...this.equip(toAgent(a)),
      hidden: [join(this.home, 'guests')],
      onEvent: (e) => {
        if (!current()) return;
        if (e.type === 'closed') closed = true;
        this.receive(a.id, e);
      },
      onApproval: async (ask) => current() && this.turns.has(a.id) ? this.ask(a.id, ask) : { allow: false },
    });
    return session;
  }

  /** Orvyn interrupts a turn, once. */
  private cut(id: string, why: string, nudge?: string) {
    const turn = this.turns.get(id), session = this.sessions.get(id);
    if (!turn?.begun || !session || turn.cut) return;
    turn.cut = why; turn.nudge = nudge;
    session.interrupt().catch((err) => {
      if (this.turns.get(id) !== turn) return; // it ended by itself first
      session.close();
      this.receive(id, { type: 'closed', reason: `Could not be paused: ${err.message}.` });
    });
  }

  /** The first time it hears what it repeats and goes on. If that did not help, it waits for the user. */
  private stuck(id: string, { what, times }: { what: string; times: number }) {
    const ran = `"${what}" ${times} times with the same result`;
    if (this.nudged.has(id)) return this.cut(id, `Interrupted after repeating ${ran}, also after a reminder. Send a message to continue.`);
    this.cut(id, `Interrupted by Orvyn for repeating ${ran}. It is told to try something else.`,
      `Orvyn stopped your turn: you repeated ${ran}, and nothing changed in between. Do not repeat it again. Work out from what you already have why it comes out this way, and try something else. If you cannot get further, call report_blocker and say what you need, or say it in your reply if you do not have that tool.`);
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
        const turn = this.turns.get(id);
        if (!turn) break;
        if (e.state === 'started') { if (++turn.steps === MAX_STEPS) this.cut(id, `Interrupted after ${MAX_STEPS} steps in one turn. Send a message to continue.`); break; }
        const found = turn.loop.add(summary, e.state === 'failed', e.output);
        if (found) this.stuck(id, found);
        break;
      }
      case 'notice': this.log(id, 'status', { to: this.row(id).status, detail: e.text }); break;
      case 'spending': { const turn = this.turns.get(id); if (turn) { turn.spending = e.usage; this.check(id); } break; }
      case 'usage': {
        const turn = this.turns.get(id), known = turn?.spending;
        if (turn) turn.spending = undefined;
        // An interrupted turn may be reported short.
        this.use(id, spent(known) > spent(e.usage) ? known! : e.usage);
        break;
      }
      case 'turn_ended': if (this.turns.has(id)) this.endTurn(id, e.outcome, e.error); break;
      case 'closed':
        this.sessions.delete(id);
        this.settleUsage(id);
        if (!this.turns.delete(id)) break; // idle: the next message opens the session again
        this.expire(id);
        this.move(id, 'disconnected', `${e.reason} Send a message to continue where it left off.`);
        this.pump();
    }
  }

  private use(id: string, usage: Usage) {
    const { input, cached, output } = this.row(id);
    this.log(id, 'usage', { ...usage }, { input: (input ?? 0) + usage.input, cached: (cached ?? 0) + usage.cached, output: (output ?? 0) + usage.output });
  }

  /** Keeps what a turn used if it ended without saying it. */
  private settleUsage(id: string) {
    const turn = this.turns.get(id), known = turn?.spending;
    if (turn && known) { turn.spending = undefined; this.use(id, known); }
  }

  private endTurn(id: string, outcome: 'completed' | 'interrupted' | 'failed', error?: string) {
    const { cut, nudge, byUser } = this.turns.get(id) ?? {};
    this.settleUsage(id);
    this.turns.delete(id);
    this.expire(id);
    if (outcome === 'completed') this.move(id, 'completed');
    else if (outcome === 'interrupted') this.move(id, 'waiting', !byUser && cut || 'Interrupted. Send a message to continue.');
    else this.move(id, 'failed', error ?? 'The turn failed without an explanation.');
    if (outcome === 'interrupted' && nudge && !byUser) { this.nudged.add(id); this.addMessage(id, nudge, this.orvyn(id)); this.move(id, 'queued', 'Starting'); }
    // It waits for tokens, unless you added some before the turn had ended.
    else if (this.held(this.row(id))) this.resume(id);
    // After any other interrupt only the user's own message may start it again.
    else if (outcome !== 'failed' && this.db.prepare(`SELECT 1 FROM messages WHERE agent = ? AND delivered_at IS NULL AND NOT quiet ${outcome === 'interrupted' ? 'AND sender IS NULL' : ''}`).get(id)) this.move(id, 'queued', 'Starting');
    this.nap(id);
    this.pump();
  }

  /** Ends the program of an agent that stays idle, which else keeps 100 to 200 MB. Its next message opens the same conversation again. */
  private nap(id: string) {
    clearTimeout(this.naps.get(id));
    this.naps.set(id, setTimeout(() => {
      this.naps.delete(id);
      const session = this.sessions.get(id);
      if (!session || this.turns.has(id) || !this.row(id).session) return;
      if (session.busy?.()) return this.nap(id);
      this.sessions.delete(id); // first, so that its end is not news
      session.close();
    }, this.sleep).unref());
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
      if (this.held(this.row(id))) continue; // it still waits for tokens
      if (canMove(status, 'disconnected')) this.move(id, 'disconnected', 'Orvyn was closed. Send a message to continue where it left off.');
    }
  }

  private row(id: string): Row {
    const r = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Row | undefined;
    if (!r) throw new UserError('That agent does not exist.');
    return r;
  }

  private approval(id: string) { return toApproval(this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as Row); }

  private addMessage(agentId: string, body: string, from?: From, quiet = false) {
    const id = Number(this.db.prepare('INSERT INTO messages (agent, body, sender, kind, reply_to, hops, quiet) VALUES (?, ?, ?, ?, ?, ?, ?)').run(agentId, body, from?.id ?? null, from?.kind ?? null, from?.replyTo ?? null, from?.hops ?? 0, quiet ? 1 : 0).lastInsertRowid);
    this.log(agentId, 'user', { id, text: body, from: from?.name, fromId: from?.kind && from.id, kind: from?.kind, replyTo: from?.replyTo });
    return id;
  }

  /** Orvyn as a sender. It keeps the count, so its reminders do not give two agents a fresh start. */
  private orvyn(agentId: string): From { return { id: 'Orvyn', name: 'Orvyn', hops: this.hops(agentId) }; }

  /** How many agent messages in a row led to this agent's latest turn. The user speaking starts the count again. */
  private hops(agentId: string) {
    const turn = this.db.prepare('SELECT sender, hops FROM messages WHERE agent = ? AND delivered_at = (SELECT max(delivered_at) FROM messages WHERE agent = ?)').all(agentId, agentId) as Row[];
    return turn.some((m) => !m.sender) ? 0 : Math.max(0, ...turn.map((m) => m.hops));
  }

  private move(id: string, to: Status, detail?: string) {
    const from = this.row(id).status as Status;
    if (!canMove(from, to)) throw new Error(`An agent cannot go from ${from} to ${to}.`);
    this.expecting.delete(id);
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
