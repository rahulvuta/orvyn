import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { byName, shortName, type AgentPack } from '../shared/graph.ts';
import { isContract, type Affected, type Alert, type Impact, type SymbolChange, type Use } from '../shared/impact.ts';
import type { Agent, Change } from '../shared/types.ts';
import { moreTests } from './coverage.ts';
import { asData } from './data.ts';
import type { Engine } from './engine.ts';
import type { Route } from './http.ts';
import type { Queue } from './queue.ts';
import { askPredictor, type Job } from './workers.ts';
import { changedFiles, snapshot, target } from './worktrees.ts';

/** How long evidence waits for the prediction before it goes out without it. */
const WAIT_MS = 20_000;
/** How long a change that passes waits to hear whether it fits what landed meanwhile. Longer, since going on without that can land broken code. */
const CLASH_WAIT_MS = 2 * 60_000;
/** How long a test waits to hear which tests to run first. */
const TESTS_WAIT_MS = 2000;

const names = (words: string, name: string) => new RegExp(`(?<![\\w$])${name.replace(/[^\w]/g, '\\$&')}(?![\\w$])`).test(words);

const describe = (c: SymbolChange) => c.change === 'removed' ? `${c.name} in ${c.file} was removed. It was:\n${c.before}`
  : c.change === 'body' ? `${c.name} at ${c.file}:${c.line} works differently inside. Its signature and description are the same.`
  : `${c.name} at ${c.file}:${c.line} changed.\nBefore:\n${c.before}\nNow:\n${c.after}`;

/** Predicts what each change affects, and tells agents when code they rely on has landed differently. It can ask for a second look, but never decides what lands. */
export class Impacts {
  private engine: Engine;
  private db: DatabaseSync;
  private graph: string;
  private line: Promise<unknown> = Promise.resolve();
  private job: Job | null = null;
  private closed = false;

  constructor(o: { engine: Engine; db: DatabaseSync; queue: Queue; /** The file of the stored graph. */ graph: string }) {
    this.engine = o.engine; this.db = o.db; this.graph = o.graph;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS impacts (change INTEGER PRIMARY KEY REFERENCES changes(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS alerts (change INTEGER NOT NULL REFERENCES changes(id), agent TEXT NOT NULL REFERENCES agents(id), reason TEXT NOT NULL, PRIMARY KEY (change, agent));
    `);
    o.engine.impact = (id) => this.label(id);
    o.queue.cause = (id, failing) => this.cause(id, failing);
    o.queue.affected = (id, target) => this.testsOf(id, target);
    o.queue.clash = (id, target) => this.clash(id, target);
    o.engine.subscribe((m) => {
      if (m.kind !== 'event' || m.event.type !== 'change' || !m.change) return;
      const { change } = m, { state } = m.event.data;
      if (state === 'submitted' || state === 'validating') void this.next(() => this.work(change));
      if (state === 'landed') void this.next(() => this.landed(change));
    });
  }

  /** One at a time and in order, so a change that lands has been worked out by then. */
  next(job: () => Promise<void>) {
    this.line = this.line.then(() => (this.closed ? undefined : job())).catch((e) => { if (!this.closed) console.error(e); });
    return this.line;
  }

  private get(id: number): Impact | null {
    const r = this.db.prepare('SELECT data FROM impacts WHERE change = ?').get(id) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : null;
  }

  private async work(change: Change) {
    const repo = this.engine.project()?.path;
    if (!repo) return;
    const { commit } = await target(repo);
    // It may have passed or failed its check while others were ahead of it here. Whoever looks at it, or relies on it once it lands, still needs this.
    if (this.get(change.id)?.target === commit || !['submitted', 'validating', 'awaiting', 'blocked'].includes(this.engine.change(change.id).state)) return;
    const found = await this.ask<Impact>('predict', { repo, base: change.base, target: commit, head: change.head })
      .catch((e): Impact => ({ target: commit, changes: [], affected: [], tests: [], uncertain: [], relies: { changes: [], affected: [] }, problem: (e as Error).message }));
    if (this.closed) return;
    this.db.prepare('INSERT INTO impacts VALUES (?, ?) ON CONFLICT(change) DO UPDATE SET data = excluded.data').run(change.id, JSON.stringify(found));
    this.engine.announce({ kind: 'change', change: this.engine.change(change.id) });
  }

  /** Has the worker look something up. Only from a job given to `next`. The signal stops it, so that it holds nobody up. */
  ask<T>(what: 'predict' | 'uses' | 'collide', input: object, signal?: AbortSignal) {
    const { job, answer } = askPredictor(what, { ...input, graph: this.graph });
    this.job = job;
    const stop = () => void job.stop();
    signal?.addEventListener('abort', stop, { once: true });
    return (answer as Promise<T>).finally(() => { this.job = null; signal?.removeEventListener('abort', stop); });
  }

  /** A few words for the merge line. */
  private label(id: number) {
    const i = this.get(id);
    if (!i || i.problem) return '';
    const open = i.affected.filter((a) => !a.edited);
    return [i.relies.changes.length && `relies on changed ${i.relies.changes.slice(0, 2).map((c) => c.name).join(', ')}`, open.length && `affects ${open.length}`].filter(Boolean).join(', ');
  }

  /** Until all predictions asked for so far are done, or this time is over. */
  private async wait(ms: number) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.line, new Promise((ok) => { timer = setTimeout(ok, ms); })]);
    clearTimeout(timer);
  }

  /** The test files that a change affects, and its own that use what landed meanwhile. */
  private async testsOf(id: number, target: string): Promise<string[]> {
    if (this.get(id)?.target !== target) await this.wait(TESTS_WAIT_MS);
    const i = this.get(id), repo = this.engine.project()?.path;
    return !i || i.problem || !repo ? [] : this.testFiles(i, repo);
  }

  /** The test files that a prediction names, also those that only a run has shown to cover the code. */
  testFiles(i: Impact, repo: string) {
    return [...new Set([...i.tests, ...moreTests(this.db, repo, i.changes, i.tests), ...i.relies.affected.filter((a) => a.kind === 'test')].map((a) => a.file))];
  }

  /** What likely makes a change fail, for its agent: landed code it relies on, or else its own edits that the failing tests run. Empty if the graph does not know. */
  private async cause(id: number, failing: string[]) {
    await this.wait(WAIT_MS);
    const found = this.get(id), relies = found?.relies;
    if (!relies?.changes.length) {
      const run = found?.tests.filter((t) => failing.some((f) => f.includes(t.name))) ?? [];
      const own = found?.changes.filter((c) => c.change !== 'added' && run.some((t) => t.via === c.name)).slice(0, 8) ?? [];
      return own.length ? `The code graph shows a likely cause. The failing tests run this code, which you changed: ${own.map((c) => `${c.name} (${c.file}:${c.line})`).join(', ')}.` : '';
    }
    const users = relies.affected.map((a) => `${a.name} (${a.file}:${a.line})${byName(a.link)}`).slice(0, 10).join(', ');
    return `The code graph shows a likely cause. Since you started, this landed:\n\n${asData('What changed', relies.changes.slice(0, 8).map(describe).join('\n\n'))}\n\nYour change relies on it here: ${users}.`;
  }

  /** Where a change and what landed since it was started use each other across something that one of them removed or gave a new signature. */
  private async clash(id: number, target: string) {
    if (this.get(id)?.target !== target) await this.wait(CLASH_WAIT_MS);
    const found = this.get(id);
    if (found?.target !== target) return null;
    // Tests are left out, since they have just passed, and so is what only shares a name.
    const breaks = (a: Affected) => a.risk === 'break' && a.kind !== 'test' && (!a.link || a.link === 'by-hand');
    const landed = found.affected.filter((a) => a.arrived && !a.edited && breaks(a)), own = found.relies.affected.filter(breaks);
    const [first] = [...landed, ...own];
    if (!first) return null;
    const changed = [...found.changes.filter((c) => landed.some((a) => a.via === c.name)), ...found.relies.changes.filter((c) => own.some((a) => a.via === c.name))];
    const uses = (all: Affected[]) => all.slice(0, 8).map((a) => `${a.name} (${a.file}:${a.line}) uses ${a.via}`).join(', ');
    return {
      why: landed.length ? `${first.name} landed meanwhile and uses ${first.via}, which this changes` : `${first.name} uses ${first.via}, which changed meanwhile`,
      evidence: [
        asData('What changed', changed.slice(0, 8).map(describe).join('\n\n')),
        landed.length && `You changed that, and this landed since you started: ${uses(landed)}.`,
        own.length && `Your change relies on what landed since you started: ${uses(own)}.`,
      ].filter(Boolean).join('\n\n'),
    };
  }

  // --- after landing ---

  private async landed(change: Change) {
    // shortcut: closing Orvyn before the prediction of a tested change is done loses it, and then nobody is alerted. Work it out at the start if that happens.
    const impact = this.get(change.id), project = this.engine.project();
    if (!impact || !project) return;
    const altered = impact.changes.filter((c) => c.change !== 'added');
    if (!altered.length) return;
    const { commit } = await target(project.path), contract = altered.filter(isContract);
    const others = this.engine.agents().filter((a) => a.id !== change.agentId && a.status !== 'canceled');
    const old = new Map(others.map((a) => [a.id, this.outdate(a.id, change.id, altered)]));
    if (!contract.length) return;
    const uses = await this.uses(project.path, others.map((a) => a.id), contract);
    // Working that out took a while, so each agent is looked at again as it is now.
    for (const { id } of others) if (this.engine.agent(id).status !== 'canceled') await this.alert(this.engine.agent(id), change, contract, old.get(id)!, commit, impact, uses[id]);
  }

  /** Where each agent's unlanded edits use what changed. An agent is missing from the answer if that could not be worked out. */
  private async uses(repo: string, ids: string[], contract: SymbolChange[]): Promise<Record<string, Use[]>> {
    const work: { agent: string; base: string; head: string }[] = [];
    for (const id of ids) {
      const { worktree, base, access } = this.engine.agent(id);
      if (!this.active(this.engine.agent(id)) || access !== 'write' || !worktree || !existsSync(worktree)) continue;
      // It may be writing files at this very moment.
      try { if ((await changedFiles(worktree, base)).length) work.push({ agent: id, base, head: await snapshot(worktree, base) }); } catch { /* its text is searched instead */ }
    }
    if (!work.length || this.closed) return {};
    return this.ask<Record<string, Use[]>>('uses', { repo, ids: contract.map((c) => c.id), work }).catch(() => ({}));
  }

  /** Marks what an agent was given at its start and is no longer true. */
  private outdate(agentId: string, change: number, altered: SymbolChange[]): string[] {
    const r = this.db.prepare("SELECT data FROM context_packs WHERE agent = ?").get(agentId) as { data: string } | undefined;
    const given = r && JSON.parse(r.data) as AgentPack;
    if (!given?.pack) return [];
    const hit = given.pack.items.flatMap((i) => altered.filter((c) => i.file === c.file && (i.name === c.name || i.kind === 'file')).map((c) => c.id));
    const old = [...new Set(hit)];
    if (old.length) {
      given.stale = [...given.stale ?? [], ...old.map((id) => ({ name: altered.find((c) => c.id === id)!.name, change }))];
      this.db.prepare('UPDATE context_packs SET data = ? WHERE agent = ?').run(JSON.stringify(given), agentId);
    }
    return old;
  }

  /** Tells an agent once per change, and only about what it can see to rely on. */
  private async alert(agent: Agent, change: Change, contract: SymbolChange[], old: string[], commit: string, impact: Impact, found?: Use[]) {
    if (!this.active(agent)) return;
    const own = agent.access === 'write' && agent.worktree && existsSync(agent.worktree) ? await changedFiles(agent.worktree, agent.base) : [];
    const uses = contract.flatMap((c) => {
      const u = found?.filter((x) => x.id === c.id).sort((x, y) => Number(x.how === 'may use') - Number(y.how === 'may use'))[0];
      if (u) return [{ c, why: `your unlanded ${u.file} ${u.how} ${c.name}${u.how === 'may use' ? ` (${u.text} on line ${u.line})` : ''}` }];
      // The code could not be read, so any mention counts.
      const f = !found && own.find((o) => names(o.text, shortName(c.name)));
      return f ? [{ c, why: `your unlanded ${f.path} names ${c.name}` }] : [];
    });
    const touches = contract.flatMap((c) => {
      const a = impact.affected.find((x) => x.via === c.name && x.steps === 1 && !x.edited && (own.some((o) => o.path === x.file) || names(agent.task, x.file)));
      return a && !uses.some((u) => u.c === c) ? [{ c, why: `${a.name} in ${a.file}, which you work on, uses ${c.name}${byName(a.link)}` }] : [];
    });
    const given = contract.filter((c) => old.includes(c.id) && ![...uses, ...touches].some((u) => u.c === c)).map((c) => ({ c, why: `${c.name} was in the code you were given at the start` }));
    const all = [...uses, ...touches, ...given];
    if (!all.length) return;
    const reason = all.map((a) => a.why).join('; ');
    if (!this.db.prepare('INSERT OR IGNORE INTO alerts VALUES (?, ?, ?)').run(change.id, agent.id, reason).changes) return;
    const writes = agent.access === 'write';
    // An idle agent's handed-in work is tested with the landed code anyway, so only one in the middle of its work gets a turn for this, or one that is stuck, since this may be what it waits for.
    const wake = writes && uses.length + touches.length > 0 && (this.engine.working(agent.id) || agent.status === 'blocked');
    this.engine.tell(agent.id, [
      `Code you may rely on changed: #${change.id} by ${this.engine.agent(change.agentId).name} has landed.`,
      asData('What changed', all.slice(0, 8).map((a) => describe(a.c)).join('\n\n')),
      `You are told because ${reason}.`,
      writes ? 'The landed code is now merged into your worktree. If Git could not merge a file, it holds conflict markers: resolve them first. Check whether your work still fits. If you change something, hand it in with submit_change. If nothing needs to change, go on with your task.' : 'query_graph shows the new code.',
    ].join('\n\n'), writes ? commit : undefined, wake);
    this.engine.announce({ kind: 'change', change: this.engine.change(change.id) });
  }

  /** It is working, or it has something that has not landed. */
  active(a: Agent) {
    if (a.status !== 'completed') return true;
    const c = this.engine.lastChange(a.id);
    return !!c && ['submitted', 'validating', 'awaiting', 'blocked'].includes(c.state);
  }

  routes: Route = async (method, [area, id, action]) => {
    if (area !== 'changes' || !/^\d+$/.test(id ?? '') || method !== 'GET' || action !== 'impact') return;
    const impact = this.get(Number(id)), repo = this.engine.project()?.path;
    // Looked up now and not in the prediction, as this change's own check may have run since.
    if (impact && repo) impact.tests.push(...moreTests(this.db, repo, impact.changes, impact.tests));
    return { impact, alerts: this.db.prepare('SELECT agent AS agentId, reason FROM alerts WHERE change = ? ORDER BY rowid').all(Number(id)) as Alert[] };
  };

  async close() { this.closed = true; await this.job?.stop(); }
}
