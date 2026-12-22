import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Agent, Change, Finding, Provider, Review } from '../shared/types.ts';
import type { Adapter } from './adapters/adapter.ts';
import type { Auto } from './auto.ts';
import { asData } from './data.ts';
import { UserError, type Engine } from './engine.ts';
import type { Route } from './http.ts';
import { tool, type Tool } from './mcp.ts';
import type { Roles } from './roles.ts';
import { diffText } from './worktrees.ts';

/** How many reviews may ask for changes before the user decides. */
const ROUNDS = 2;
const EVENT = 'change_submitted';
const DIFF_LIMIT = 40_000;

type DiffLine = { file: string; line: number; sign: ' ' | '+' | '-'; text: string };

/** Every line a diff shows, with its real number: in the new file, or in the old one for a removed line. */
export function readDiff(diff: string): DiffLine[] {
  const found: DiffLine[] = [];
  let old = '', file = '', before = 0, after = 0, leftBefore = 0, leftAfter = 0;
  for (const l of diff.split('\n')) {
    if (leftBefore > 0 || leftAfter > 0) {
      const sign = l[0], text = l.slice(1);
      if (sign === '\\') continue; // "No newline at end of file"
      if (sign === '-') { found.push({ file, line: before++, sign, text }); leftBefore--; }
      else {
        found.push({ file, line: after++, sign: sign === '+' ? '+' : ' ', text }); leftAfter--;
        if (sign !== '+') { before++; leftBefore--; }
      }
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (hunk) [before, leftBefore, after, leftAfter] = [Number(hunk[1]), Number(hunk[2] ?? 1), Number(hunk[3]), Number(hunk[4] ?? 1)];
    else if (l.startsWith('--- ')) old = l.slice(4).replace(/^a\//, '').replace(/\t$/, '');
    else if (l.startsWith('+++ ')) { const to = l.slice(4).replace(/\t$/, ''); file = to === '/dev/null' ? old : to.replace(/^b\//, ''); }
  }
  return found;
}

const show = (lines: DiffLine[]) => lines.map((l, i) => {
  const same = lines[i - 1]?.file === l.file;
  const gap = same && l.sign !== '-' && lines[i - 1].sign !== '-' && l.line !== lines[i - 1].line + 1;
  return `${same ? gap ? '...\n' : '' : `\n${l.file}\n`}${l.sign}${String(l.line).padStart(5)}  ${l.text}`;
}).join('\n').trim();

const list = (r: Pick<Review, 'summary' | 'findings'>) =>
  [r.summary, ...r.findings.map((f, i) => `${i + 1}. ${f.file}:${f.line}\n   ${f.code.trim()}\n   ${f.problem}`)].filter(Boolean).join('\n\n');

const toReview = (r: Record<string, any>): Review => ({ change: r.change_id, reviewer: r.reviewer, verdict: r.verdict, summary: r.summary, findings: JSON.parse(r.findings) });

/** When a change is submitted, an agent from the other provider reviews its real diff. */
export class Reviews {
  private engine: Engine;
  private db: DatabaseSync;
  private roles: Roles;
  private adapters: Record<Provider, Adapter>;
  private auto: Auto;

  constructor(o: { engine: Engine; db: DatabaseSync; roles: Roles; adapters: Record<Provider, Adapter>; auto: Auto }) {
    this.engine = o.engine; this.db = o.db; this.roles = o.roles; this.adapters = o.adapters; this.auto = o.auto;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS triggers (event TEXT PRIMARY KEY, role TEXT);
      CREATE TABLE IF NOT EXISTS trigger_runs (trigger TEXT NOT NULL, event INTEGER NOT NULL, PRIMARY KEY (trigger, event));
      CREATE TABLE IF NOT EXISTS reviews (
        change_id INTEGER PRIMARY KEY REFERENCES changes(id), reviewer TEXT, verdict TEXT NOT NULL DEFAULT 'open',
        summary TEXT NOT NULL DEFAULT '', findings TEXT NOT NULL DEFAULT '[]'
      );
      INSERT OR IGNORE INTO triggers VALUES ('${EVENT}', 'reviewer');
    `);
    // Nothing continues by itself after a restart, so an unfinished review is the user's to restart.
    for (const { id } of this.db.prepare("SELECT id FROM changes WHERE state = 'submitted' AND review = 'pending'").all() as { id: number }[]) this.stick(id, 'Orvyn was closed during the review');
    // Decided as the change is saved, so the merge line can never take it first.
    o.engine.review = () => this.role() ? 'pending' : 'none';
    o.engine.subscribe((m) => {
      if (m.kind !== 'event') return;
      const { event, agent, change } = m;
      if (event.type === 'change' && event.data.state === 'submitted' && change?.review === 'pending') this.submitted(event.id, change.id);
      if (event.type === 'status' && ['blocked', 'failed', 'canceled', 'disconnected'].includes(agent.status))
        for (const c of this.openFor(agent.id)) this.stick(c, `${agent.name} did not finish the review: ${agent.activity}`);
    });
  }

  // --- the trigger ---

  /** The role that reviews submitted changes. Null when reviews are off. */
  private role() { return (this.db.prepare('SELECT role FROM triggers WHERE event = ?').get(EVENT) as { role: string | null }).role; }

  private setRole(id: unknown) {
    if (id !== null && (typeof id !== 'string' || !this.roles.current(id).tools.includes('submit_review'))) throw new UserError('Choose a role that can use submit_review.');
    this.db.prepare('UPDATE triggers SET role = ? WHERE event = ?').run(id, EVENT);
  }

  /** Runs at most once for each event, however often that event arrives. */
  submitted(eventId: number, changeId: number) {
    if (this.db.prepare('INSERT OR IGNORE INTO trigger_runs VALUES (?, ?)').run(EVENT, eventId).changes) void this.start(changeId);
  }

  private async start(id: number) {
    const current = () => { const c = this.engine.change(id); return c.state === 'submitted' && c.review === 'pending'; };
    try {
      const change = this.engine.change(id), author = this.engine.agent(change.agentId);
      const role = this.roles.current(this.role() ?? 'reviewer');
      if (!role.tools.includes('submit_review')) throw new UserError(`The role ${role.name} can no longer use submit_review.`);
      const request = await this.request(change, author);
      let reviewer = this.known(author, role.id, role.version);
      if (!reviewer) {
        const provider: Provider = author.provider === 'claude' ? 'codex' : 'claude';
        const pick = role.model === 'auto' ? await this.auto.pick({ task: `Review: ${change.summary}`, role, only: provider }) : null;
        const { problem, models } = pick ? { problem: null, models: [{ id: pick.model }] } : await this.adapters[provider].check();
        if (problem) throw new UserError(problem);
        if (!current()) return;
        const model = (role.provider === provider && models.find((m) => m.id === role.model)) || models[0];
        if (!model) throw new UserError('The other provider offers no model.');
        // Always read-only, whatever the role allows elsewhere: a reviewer does not fix what it judges.
        reviewer = await this.engine.createAgent({ provider, model: model.id, role: { ...role, access: 'read' }, task: `Review the changes of ${author.name}`, message: request, base: change.head, near: author.id, chosen: pick?.reason });
        this.open(id, reviewer);
      } else if (current()) { this.open(id, reviewer); this.engine.tell(reviewer, request, change.head); }
      else return;
      this.engine.record(reviewer, 'review', { change: id, toId: author.id, to: author.name });
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      if (current()) this.stick(id, `The review could not start: ${(e as Error).message}`);
    }
  }

  private open(id: number, reviewer: string) {
    this.db.prepare("INSERT INTO reviews (change_id, reviewer) VALUES (?, ?) ON CONFLICT(change_id) DO UPDATE SET reviewer = excluded.reviewer, verdict = 'open'").run(id, reviewer);
  }

  /** The agent that already reviews this author remembers what it asked for. */
  private known(author: Agent, roleId: string, version: number) {
    return (this.db.prepare(`SELECT a.id FROM reviews r JOIN changes c ON c.id = r.change_id JOIN agents a ON a.id = r.reviewer
      WHERE c.agent = ? AND a.status <> 'canceled' AND a.role = ? AND a.role_version = ? ORDER BY c.id DESC LIMIT 1`).get(author.id, roleId, version) as { id: string } | undefined)?.id;
  }

  reviewersOf(agentId: string) {
    return (this.db.prepare('SELECT DISTINCT r.reviewer FROM reviews r JOIN changes c ON c.id = r.change_id WHERE c.agent = ? AND r.reviewer IS NOT NULL').all(agentId) as { reviewer: string }[]).map((r) => r.reviewer);
  }

  private async request(change: Change, author: Agent) {
    const full = show(await this.lines(change));
    const earlier = this.chain(change).filter((r) => r.change !== change.id && r.verdict === 'changes_requested').at(-1);
    return [
      `Review change #${change.id} by ${author.name}. Your worktree holds exactly this version. Everything it changes is shown below, so you need no Git command to see it. If a command is declined, judge what you can see and say in the summary what you could not check.`,
      asData('What the author says it does', change.summary),
      earlier && `It replaces #${earlier.change}. ${asData('What the review of that version asked for', list(earlier))}\n\nCheck first whether each of these is really fixed.`,
      asData('The diff, with line numbers', full.length > DIFF_LIMIT ? `${full.slice(0, DIFF_LIMIT)}\n(cut here)` : full || 'It changes no text lines.'),
      full.length > DIFF_LIMIT && 'The diff was too long to show in full. Read the changed files in your worktree.',
      `When you are done, call submit_review with change ${change.id}. Every finding needs a file and a line that the diff shows. If the problem is in code the diff does not show, cite the changed line that causes it and name the other place in the text.`,
    ].filter(Boolean).join('\n\n');
  }

  private async lines(change: Change) {
    const repo = this.engine.project()!.path;
    return readDiff(await diffText(repo, [`${change.base}...${change.head}`]));
  }

  // --- the verdict ---

  tools: Record<string, Tool> = {
    submit_review: tool({
      description: 'Give your verdict on a change Orvyn asked you to review. Ask for changes only for real problems, each with its file and line.',
      input: {
        change: z.number().int().describe('The number of the change'),
        verdict: z.enum(['approve', 'request_changes']),
        summary: z.string().min(1).max(2000),
        findings: z.array(z.object({ file: z.string(), line: z.number().int(), problem: z.string().min(1).max(2000) })).max(30).default([]),
      },
      run: async (agent, a) => {
        const check = () => {
          const r = this.row(a.change);
          if (r?.reviewer !== agent.id) throw new UserError(`Orvyn did not ask you to review #${a.change}.`);
          const c = this.engine.change(a.change);
          if (c.state !== 'submitted' || r.verdict !== 'open') throw new UserError(`#${c.id} at ${c.head.slice(0, 7)} is out of date, so this review does not count. End your turn. If there is a newer version, you will be asked to review it.`);
          return c;
        };
        const change = check();
        if (a.verdict === 'request_changes' && !a.findings.length) throw new UserError('Asking for changes needs at least one finding with a file and a line.');
        const lines = await this.lines(change);
        const findings = a.findings.map((f): Finding | string => {
          const file = f.file.replace(`${agent.worktree}/`, '').replace(/^\.\//, '');
          const here = lines.filter((l) => l.file === file && l.line === f.line);
          const at = here.find((l) => l.sign !== '-') ?? here[0];
          return at ? { file, line: f.line, problem: f.problem, code: at.text } : `${f.file}:${f.line} is not in the diff.`;
        });
        const wrong = findings.filter((f) => typeof f === 'string');
        if (wrong.length) throw new UserError(`The review was not accepted. ${wrong.join(' ')} The diff covers ${[...new Set(lines.map((l) => l.file))].join(', ')}. Use the line numbers it shows.`);
        check(); // it may have been replaced meanwhile
        this.decide(change, agent, { summary: a.summary, findings: findings as Finding[] }, a.verdict === 'approve');
        return `Your review of #${change.id} is recorded. End your turn.`;
      },
    }),
  };

  private decide(change: Change, reviewer: Agent, r: Pick<Review, 'summary' | 'findings'>, approved: boolean) {
    this.db.prepare('UPDATE reviews SET verdict = ?, summary = ?, findings = ? WHERE change_id = ?').run(approved ? 'approved' : 'changes_requested', r.summary, JSON.stringify(r.findings), change.id);
    this.engine.record(reviewer.id, 'review', { change: change.id, toId: change.agentId, to: this.engine.agent(change.agentId).name, verdict: approved ? 'approved' : 'changes_requested', text: list(r) });
    if (approved) return this.engine.setChange(change.id, { review: 'approved' }, `Approved by ${reviewer.name}`);
    const chain = this.chain(change);
    const rounds = chain.slice(chain.findLastIndex((x) => x.verdict === 'approved') + 1).filter((x) => x.verdict === 'changes_requested').length;
    if (rounds >= ROUNDS) return this.stick(change.id, `${reviewer.name} still asks for changes after ${rounds} reviews`);
    this.sendBack(change.id);
  }

  /** Gives the author the findings. */
  private sendBack(id: number) {
    const change = this.engine.change(id), r = this.row(id);
    if (!r?.findings.length) throw new UserError('There are no findings to send.');
    const reviewer = r.reviewer ? this.engine.agent(r.reviewer).name : 'The reviewer';
    try {
      this.engine.tell(change.agentId, `${reviewer} reviewed your change #${id} and asks for changes.\n\n${asData(`What ${reviewer} found`, list(r))}\n\nCheck each finding against the code. Fix the ones that are right, then hand the work in again with submit_change. If you think none of them is right, call report_blocker and say why.`);
    } catch (e) { return this.stick(id, `${reviewer} asks for changes. ${(e as Error).message}`); }
    this.engine.setChange(id, { review: 'changes_requested' }, `${reviewer} asks for changes`);
  }

  private stick(id: number, why: string) { this.engine.setChange(id, { review: 'stuck' }, why); }

  // --- reading ---

  /** What a reviewer still has to do, in words that fit after "did not". */
  owed(a: Agent) {
    const [id] = this.openFor(a.id);
    return id ? `call submit_review for change ${id}` : undefined;
  }

  private openFor(reviewer: string) {
    return (this.db.prepare("SELECT c.id FROM reviews r JOIN changes c ON c.id = r.change_id WHERE r.reviewer = ? AND r.verdict = 'open' AND c.state = 'submitted' AND c.review = 'pending'").all(reviewer) as { id: number }[]).map((r) => r.id);
  }

  private row(id: number) {
    const r = this.db.prepare('SELECT * FROM reviews WHERE change_id = ?').get(id);
    return r && toReview(r);
  }

  /** The reviews of this change and of the versions it replaced, oldest first. */
  private chain(change: Change) {
    return this.db.prepare(`SELECT r.* FROM reviews r JOIN changes c ON c.id = r.change_id WHERE c.agent = ? AND c.id <= ?
      AND c.id > coalesce((SELECT max(id) FROM changes WHERE agent = ? AND id < ? AND state <> 'replaced'), 0) ORDER BY c.id`).all(change.agentId, change.id, change.agentId, change.id).map(toReview);
  }

  // --- what the user can do ---

  routes: Route = async (method, [area, id, action], body) => {
    if (area === 'reviewer' && method === 'POST' && !id) { this.setRole(body.role); return {}; }
    if (area === 'roles' && method === 'GET' && !id) return { roles: this.roles.list(), reviewer: this.role() };
    if (area !== 'changes' || !/^\d+$/.test(id ?? '')) return;
    const change = this.engine.change(Number(id));
    if (method === 'GET' && action === 'reviews') return this.chain(change);
    if (method !== 'POST' || !['accept', 'review', 'revise'].includes(action)) return;
    if (change.state !== 'submitted' || !['pending', 'changes_requested', 'stuck'].includes(change.review)) throw new UserError('This change is not waiting for a review.');
    if (action === 'accept') {
      this.db.prepare("UPDATE reviews SET verdict = 'skipped' WHERE change_id = ? AND verdict = 'open'").run(change.id);
      this.engine.setChange(change.id, { review: 'none' }, 'You let it through without an approval');
    }
    if (action === 'revise') this.sendBack(change.id);
    if (action === 'review') {
      if (change.review !== 'stuck') throw new UserError('A review is already under way.');
      this.engine.setChange(change.id, { review: 'pending' }, 'Asking for the review again');
      void this.start(change.id);
    }
    return {};
  };
}
