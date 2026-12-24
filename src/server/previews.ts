import type { DatabaseSync } from 'node:sqlite';
import type { Impact, Overlap, Preview } from '../shared/impact.ts';
import type { CheckResult } from '../shared/types.ts';
import { Assumptions } from './assumptions.ts';
import { asData } from './data.ts';
import { earlyRun } from './early.ts';
import type { Engine } from './engine.ts';
import { gitText } from './extract.ts';
import { asTheAgentSees, bare, failures, place, report } from './failures.ts';
import type { Impacts } from './impacts.ts';
import type { Queue } from './queue.ts';
import { checkout, combine, filesAt, git, runChecked, unusable } from './worktrees.ts';

/** An agent's unlanded work at one moment. */
type Work = { base: string; head: string; tree: string };
/** Two agents whose unlanded edits meet, in the order of their ids. */
export type Pair = { agents: [string, string]; work: [Work, Work]; overlaps: Overlap[] };
/** A pair to test, with everything its verdict depends on. */
type Test = Pair & { id: string; key: string; repo: string; landed: string; setup: string; command: string };
/** Something to run in the preview worktree. `run` gives what stores the verdict, which is not called if the run was stopped. */
export type Job = { id: string; key: string; agents: [string, string]; run(signal: AbortSignal): Promise<() => void> };
/** What the agents are told about a break or a conflict. */
type Evidence = { command?: string; report?: string; files?: string[] };
/** `news` names what broke, so that it is told only once. */
type Verdict = Pick<Preview, 'state' | 'names' | 'why'> & { evidence?: Evidence; news?: string[] };

const none = (why: string): Verdict => ({ state: 'none', names: [], why });
export const FLAKY = 'It failed once and passed when repeated, so it may be flaky.';
const ALREADY = 'These tests already fail without the combination.';
/** A line with which a test runner says that something failed. */
const FAILING = /✖|✗|×|\bFAIL|^\s*not ok\b|^test at /;

/**
 * Combines the unlanded work of two agents whose edits overlap and runs the tests that cover it, before either hands in.
 * It decides nothing: it tells the two and shows the user. The merge line goes first.
 * The same single line runs what one of them said its code needs, in `Assumptions`.
 */
export class Previews {
  private engine: Engine;
  private db: DatabaseSync;
  private home: string;
  private queue: Queue;
  private impacts: Impacts;
  private assumptions: Assumptions;
  /** What the last look was about, to plan again when an assumption is stated. */
  private seen?: { repo: string; landed: string; pairs: Pair[] };
  private todo: Job[] = [];
  private current: { job: Job; abort: AbortController; done: Promise<void> } | null = null;
  private closed = false;
  private said: string;

  constructor(o: { engine: Engine; db: DatabaseSync; home: string; queue: Queue; impacts: Impacts }) {
    this.engine = o.engine; this.db = o.db; this.home = o.home; this.queue = o.queue; this.impacts = o.impacts;
    // `open`: 0 the overlap ended, 1 shown, 2 it overlaps again but the verdict is from before, so it shows as waiting.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS previews (one TEXT NOT NULL REFERENCES agents(id), two TEXT NOT NULL REFERENCES agents(id), key TEXT NOT NULL, data TEXT NOT NULL, evidence TEXT NOT NULL, open INTEGER NOT NULL, PRIMARY KEY (one, two));
      CREATE TABLE IF NOT EXISTS preview_told (one TEXT NOT NULL REFERENCES agents(id), two TEXT NOT NULL REFERENCES agents(id), what TEXT NOT NULL, PRIMARY KEY (one, two, what));
    `);
    this.assumptions = new Assumptions({
      engine: o.engine, db: o.db, home: o.home,
      running: () => (this.current && !this.current.abort.signal.aborted ? this.current.job.id : ''),
      changed: () => (this.seen && this.seen.repo === this.engine.project()?.path ? this.look(this.seen.landed, this.seen.pairs) : this.announce()),
    });
    o.engine.previews = () => this.open();
    o.queue.onTesting = (on) => {
      if (!on) return this.pump();
      this.current?.abort.abort();
      this.announce();
    };
    this.said = JSON.stringify(this.open());
  }

  /** These are all the pairs that overlap now, on this landed commit. One that was tested as it is now is not tested again. */
  look(landed: string, pairs: Pair[]) {
    const project = this.engine.project();
    if (!project || this.closed) return;
    const { path: repo, setupCommand: setup, checkCommand: command } = project;
    this.seen = { repo, landed, pairs };
    const held = this.assumptions.look(repo, landed, setup, command, pairs);
    const keep = (job: Job) => this.todo.find((j) => j.id === job.id && j.key === job.key) ?? job;
    const before = new Map((this.db.prepare('SELECT one, two, key, open FROM previews').all() as { one: string; two: string; key: string; open: number }[]).map((r) => [`${r.one},${r.two}`, r]));
    this.db.prepare('UPDATE previews SET open = 0 WHERE one IN (SELECT id FROM agents WHERE project = ?)').run(repo);
    const todo: Job[] = [];
    for (const [i, pair] of pairs.entries()) {
      const id = pair.agents.join(), key = JSON.stringify([landed, pair.work[0].tree, pair.work[1].tree, setup, command]);
      const row = before.get(id), tested = row?.key === key;
      const waiting: Preview = { agents: pair.agents, state: 'waiting', testing: false, names: [], why: '' };
      this.db.prepare("INSERT INTO previews VALUES (?, ?, '', ?, '', 1) ON CONFLICT(one, two) DO UPDATE SET open = ?").run(...pair.agents, JSON.stringify(waiting), !row || tested || row.open === 1 ? 1 : 2);
      // Its verdict first, then what one said it needs.
      if (!tested) todo.push(keep(this.job({ ...pair, id, key, repo, landed, setup, command })));
      todo.push(...held[i].map(keep));
    }
    this.todo = todo;
    if (this.current && !todo.includes(this.current.job)) this.current.abort.abort();
    this.announce();
    this.pump();
  }

  /** Its work landed or is gone, so nothing with it is tested or shown any more. */
  drop(agentId: string) {
    this.todo = this.todo.filter((j) => !j.agents.includes(agentId));
    if (this.current?.job.agents.includes(agentId)) this.current.abort.abort();
    this.db.prepare('UPDATE previews SET open = 0 WHERE one = ? OR two = ?').run(agentId, agentId);
    if (this.seen) this.seen.pairs = this.seen.pairs.filter((p) => !p.agents.includes(agentId));
    this.assumptions.drop(agentId);
    this.announce();
  }

  /** What is broken for this agent right now. */
  words(agentId: string) {
    const broken = (this.db.prepare("SELECT data, evidence FROM previews WHERE open = 1 AND evidence <> '' AND (one = ? OR two = ?) ORDER BY rowid").all(agentId, agentId) as { data: string; evidence: string }[])
      .map((r) => this.message(agentId, (JSON.parse(r.data) as Preview).agents, JSON.parse(r.evidence)));
    return [...broken, ...this.assumptions.words(agentId)].join('\n\n');
  }

  /** What the message about an overlap asks of the agent that relies on the other. */
  ask(agentId: string, overlaps: Overlap[], landed: string) { return this.assumptions.ask(agentId, overlaps, landed); }

  /** Stops a running test and waits until nothing it started is left. */
  async close() {
    this.closed = true;
    const run = this.current;
    run?.abort.abort();
    await run?.done;
  }

  private open(): Preview[] {
    const rows = this.db.prepare('SELECT p.data, p.open FROM previews p JOIN agents a ON a.id = p.one WHERE p.open AND a.project = ? ORDER BY p.rowid').all(this.engine.project()?.path ?? '') as { data: string; open: number }[];
    return rows.map((r) => {
      const found = JSON.parse(r.data) as Preview;
      const testing = !!this.current && !this.current.abort.signal.aborted && this.current.job.id === found.agents.join();
      return r.open === 1 ? { ...found, testing } : { agents: found.agents, state: 'waiting', testing, names: [], why: '' };
    });
  }

  private announce() {
    this.assumptions.announce();
    const previews = this.open(), now = JSON.stringify(previews);
    if (now === this.said) return;
    this.said = now;
    this.engine.announce({ kind: 'previews', previews });
  }

  private pump() {
    const job = this.todo[0];
    if (this.closed || this.current || this.queue.testing || !job) return;
    const abort = new AbortController();
    const run = { job, abort, done: Promise.resolve() };
    this.current = run;
    this.announce();
    run.done = job.run(abort.signal)
      // Stopped is no verdict: it stays to do, unless it is no longer wanted.
      .then((save) => { if (abort.signal.aborted) return; this.todo = this.todo.filter((j) => j !== job); save(); })
      .catch((e) => console.error(e))
      .finally(() => { this.current = null; this.announce(); this.pump(); });
  }

  private job(test: Test): Job {
    return {
      id: test.id, key: test.key, agents: test.agents,
      run: (signal) => this.judge(test, signal).catch((e) => none(`Orvyn could not test this: ${e.message}`)).then((verdict) => () => this.save(test, verdict)),
    };
  }

  private save(job: Test, { state, names, why, evidence, news }: Verdict) {
    const found: Preview = { agents: job.agents, state, testing: false, names, why };
    this.db.prepare('UPDATE previews SET key = ?, data = ?, evidence = ?, open = 1 WHERE one = ? AND two = ?').run(job.key, JSON.stringify(found), evidence ? JSON.stringify(evidence) : '', ...job.agents);
    const fresh = (news ?? []).filter((what) => this.db.prepare('INSERT OR IGNORE INTO preview_told VALUES (?, ?, ?)').run(...job.agents, what).changes);
    if (!fresh.length) return;
    // Quiet: it is no reason for a turn. An agent at work also gets it with the answer of check_change or submit_change.
    for (const id of job.agents) if (this.engine.agent(id).status !== 'canceled') this.engine.tell(id, this.message(id, job.agents, evidence!), undefined, false);
  }

  private message(me: string, agents: [string, string], { command, report: failed, files }: Evidence) {
    const mine = this.engine.agent(me), other = this.engine.agent(agents.find((id) => id !== me)!), works = `${other.name} works on: ${other.title}`;
    const what = files
      ? `Git cannot join your unlanded work with that of ${other.name}. You are ${mine.name}.\n\n${asData('Where it conflicts', [works, ...files].join('\n'))}`
      : `Your unlanded work and that of ${other.name} break when they are combined. You are ${mine.name}. These tests pass for each of you alone and fail together.\n\n${asData('What fails together', `${works}\n\nCommand: ${command}\n\n${failed}`)}`;
    return `${what}\n\nOrvyn tried this on what you both have now. Nothing is blocked and nothing was handed in. Agree with ${other.name} through send_message, if you have that tool, on who adapts. If their change is what makes yours wrong and you can already write code that fits both, do. Do not weaken or delete tests. Whoever lands second is tested with the other's code.`;
  }

  private async judge({ repo, landed, setup, command, agents, work, overlaps }: Test, signal: AbortSignal): Promise<Verdict> {
    if (!command) return none('Set a check command to have it tested.');
    // Read from the landed code: an agent's own package.json must not change what command runs.
    const tests = earlyRun(command, (f) => { try { return gitText(repo, landed, f); } catch { return ''; } });
    if (!tests) return none('The check command is not one Orvyn can narrow to a few tests, so this is tested when they hand in.');

    const sides: string[] = [];
    for (const [i, { head }] of work.entries()) {
      const side = await combine(repo, landed, head);
      if (!side.commit) return none(`The work of ${this.engine.agent(agents[i]).name} conflicts with the landed code in ${side.conflicts.join(', ')}.`);
      sides.push(side.commit);
    }
    const { commit: both, conflicts } = await combine(repo, sides[0], sides[1]);
    if (!both) {
      // Where their edits of the same lines were already pointed out, it is only shown.
      const files = conflicts.filter((f) => !overlaps.some((o) => o.how === 'lines' && o.id === f));
      return { state: 'conflicts', names: conflicts, why: '', ...files.length && { evidence: { files }, news: files.map((f) => `file:${f}`) } };
    }

    let impact: Impact | undefined;
    // Stopped with the test, since the merge line waits for its own predictions in the same line.
    await this.impacts.next(async () => { if (!signal.aborted) impact = await this.impacts.ask<Impact>('predict', { repo, base: landed, target: landed, head: both }, signal).catch((e) => { if (!signal.aborted) throw e; return undefined; }); });
    signal.throwIfAborted();
    if (!impact) return none('The code could not be read, so the tests that cover it are not known.');
    const inBoth = new Set((await filesAt(repo, both)).filter(tests.runs));
    // Their own tests always count: one that imports what the other removed has no link to it any more.
    const edited = (await git(repo, ['diff', '--name-only', '-z', landed, both])).split('\0');
    const picked = [...new Set([...this.impacts.testFiles(impact, repo), ...edited])].filter((f) => inBoth.has(f));
    if (!picked.length) return none('No test covers this code.');

    /** Null if this commit has none of the tests. */
    const run = async (commit: string) => {
      const has = new Set(await filesAt(repo, commit)), files = picked.filter((f) => has.has(f));
      if (!files.length) return null;
      signal.throwIfAborted();
      return runChecked(await checkout(this.home, 'preview', repo, commit), setup, tests.command(files), signal);
    };

    const first = (await run(both))!;
    if (first.code === 0) return { state: 'passes', names: [], why: '' };
    if (unusable(first, setup)) return none(unusable(first, setup));
    const alone = [await run(sides[0]), await run(sides[1])].filter((r) => r !== null);
    const again = (await run(both))!;
    const bad = [...alone, again].map((r) => unusable(r, setup)).find(Boolean);
    if (bad) return none(bad);
    if (again.code === 0) return none(FLAKY);

    const named = (r: CheckResult) => new Map(failures(r.output).map((f) => [place(f.name), f]));
    const [one, two] = [named(first), named(again)];
    if (one.size || two.size) {
      const twice = [...two.keys()].filter((name) => one.has(name));
      if (!twice.length) return none(FLAKY);
      if (alone.some((r) => r.code !== 0 && !named(r).size)) return none('The tests do not run for one side alone, so what the two break together cannot be told.');
      const before = new Set(alone.flatMap((r) => (r.code !== 0 ? [...named(r).keys()] : [])));
      const own = twice.filter((name) => !before.has(name));
      if (!own.length) return none(ALREADY);
      return {
        state: 'breaks', names: [...new Set(own.map(bare))], why: '',
        evidence: { command: again.command, report: report(own.map((name) => two.get(name)!)) }, news: own.map((name) => `test:${name}`),
      };
    }
    // The runner cannot say which test failed, for example when a file does not even load.
    if (alone.some((r) => r.code !== 0)) return none(ALREADY);
    if (!alone.length) return none('What fails cannot be told from the output.');
    const lines = again.output.split('\n').filter((l) => FAILING.test(l));
    const hit = picked.filter((f) => lines.some((l) => l.includes(f))), names = hit.length ? hit : picked;
    return { state: 'breaks', names, why: '', evidence: { command: again.command, report: asTheAgentSees(again.output.slice(-6000)) }, news: names.map((name) => `test:${name}`) };
  }
}
