import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Change, CheckResult, Validation } from '../shared/types.ts';
import { learn } from './coverage.ts';
import { asData } from './data.ts';
import { earlyRun } from './early.ts';
import { UserError, type Engine } from './engine.ts';
import { failures, report } from './failures.ts';
import type { Route } from './http.ts';
import { reportsOf } from './report.ts';
import { checkout, diffText, filesAt, git, head, isDirty, merge, moveTarget, runChecked, target } from './worktrees.ts';

/** How often a blocked change goes back to its agent before the user has to step in. */
const AUTOMATIC_ROUNDS = 2;
/** A check that takes longer is not run again to learn from it: that is several times slower and would be stopped after 10 minutes. */
const MAX_LEARN_MS = 2 * 60_000;
/** A check that is faster than this gains nothing from an early run. */
const FAST_MS = 10_000;
/** An early run of more of the test files than this is as slow as the check. */
const MOST = 0.8;

/**
 * The only way work lands. One change at a time is merged onto the landed code in a private worktree and
 * tested there. Exit codes decide; no model does. Nothing moves `orvyn/integration` without the user.
 */
export class Queue {
  private engine: Engine;
  private db: DatabaseSync;
  private home: string;
  /** Set by whoever can say why a change fails, given the names of the failing tests. It must not throw. */
  cause: (id: number, failing: string[]) => Promise<string> = async () => '';
  /** Set by whoever can say which test files a change affects on top of this landed commit. Empty if that is not known soon. It must not throw. */
  affected: (id: number, target: string) => Promise<string[]> = async () => [];
  /** Set by whoever can say where a change that passes may still not fit what landed since it was started. Null if nothing is known. It must not throw. */
  clash: (id: number, target: string) => Promise<{ why: string; evidence: string } | null> = async () => null;
  /** Called when the line starts a test, and when it stops with none to follow. */
  onTesting = (_on: boolean) => {};
  private closed = false;
  private current: { id: number; abort: AbortController; done: Promise<void> } | null = null;
  /** Finds out what each test runs while the line waits for the user. It uses the same worktree, so it stops as soon as that is needed. */
  private learning = { abort: new AbortController(), done: Promise.resolve() };

  constructor(o: { engine: Engine; db: DatabaseSync; home: string }) {
    this.engine = o.engine; this.db = o.db; this.home = o.home;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS validations (change INTEGER PRIMARY KEY REFERENCES changes(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS checks (commit_id TEXT NOT NULL, command TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (commit_id, command));
    `);
    // Testing is Orvyn's own work and changes nothing by itself, so an unfinished test simply starts again.
    for (const { id } of this.db.prepare("SELECT id FROM changes WHERE state = 'validating'").all() as { id: number }[]) o.engine.setChange(id, { state: 'submitted' }, 'Orvyn was closed during the test. It will run again.');
    o.engine.subscribe((m) => {
      if (m.kind !== 'event' || m.event.type !== 'change') return;
      if (m.change?.id === this.current?.id && m.change?.state !== 'validating') this.current?.abort.abort(); // canceled or replaced
      this.pump();
    });
    o.engine.onProject = () => this.pump();
    this.pump();
  }

  /** The line goes first: nothing else should test while this is true. */
  get testing() { return !!this.current; }

  /** Takes the next change, unless one is being tested or is waiting for the user: later ones must be tested on top of it. */
  pump() {
    const project = this.engine.project();
    if (this.closed || this.current || !project?.checkCommand) return;
    const next = this.db.prepare(`SELECT c.id, c.state FROM changes c JOIN agents a ON a.id = c.agent
      WHERE a.project = ? AND (c.state = 'awaiting' OR (c.state = 'submitted' AND c.review IN ('none', 'approved'))) ORDER BY c.state = 'awaiting' DESC, c.id LIMIT 1`).get(project.path) as { id: number; state: string } | undefined;
    if (!next || next.state === 'awaiting') return;
    const abort = new AbortController();
    const run = { id: next.id, abort, done: Promise.resolve() };
    this.current = run;
    this.onTesting(true);
    run.done = this.validate(next.id, abort.signal).catch((e) => {
      if (!abort.signal.aborted) this.engine.setChange(next.id, { state: 'blocked' }, `Orvyn could not test this: ${e.message}`);
    }).finally(() => { this.current = null; this.pump(); if (!this.current) this.onTesting(false); });
  }

  private async validate(id: number, signal: AbortSignal) {
    const change = this.engine.change(id);
    const { path: repo, checkCommand, setupCommand } = this.engine.project()!;
    const step = (detail: string) => { signal.throwIfAborted(); this.engine.setChange(id, { state: 'validating' }, detail); };
    step('Merging onto the landed code');
    await this.stopLearning();
    const { commit } = await target(repo);
    const place = await this.checkout(repo, commit);
    const v: Validation = { target: commit, merged: null, conflicts: await merge(place, change.head, `Land #${id}: ${change.summary}`), together: null, alone: null, before: null, sentAt: null };
    if (v.conflicts.length) return this.block(change, v, signal, `Conflicts with landed code in ${v.conflicts.join(', ')}`);
    v.merged = await head(place);

    const early = await this.early(change, v, repo, place, setupCommand, checkCommand, signal, step);
    if (early.why) return this.block(change, v, signal, early.why);
    step(`Testing together: ${checkCommand}`);
    v.together = await this.check(place, v.merged, setupCommand, checkCommand, signal, early.ready);
    if (v.together.code !== 0) {
      step('It fails together. Testing each side by itself');
      v.before = await this.check(await this.checkout(repo, commit), commit, setupCommand, checkCommand, signal);
      v.alone = await this.check(await this.checkout(repo, change.head), change.head, setupCommand, checkCommand, signal);
      const why = v.before.code !== 0 ? 'The landed code already fails without this change'
        : v.alone.code !== 0 ? 'This change fails by itself' : 'Passes by itself, fails with the landed code';
      return this.block(change, v, signal, why);
    }
    // Only its agent can answer this, so a change that cannot go back is not held. Once it did, it was made on the landed code.
    const ask = change.base !== commit && this.returnable(change.agentId);
    if (ask) step('It passes. Comparing it with what landed meanwhile');
    const clash = ask ? await this.clash(id, commit) : null;
    if (clash) return this.block(change, { ...v, clash: clash.evidence }, signal, `The check passes, but ${clash.why}`);
    signal.throwIfAborted();
    this.save(id, v);
    this.engine.setChange(id, { state: 'awaiting' }, 'Passed together with the landed code');
    if (this.closed || v.together.ms > MAX_LEARN_MS) return;
    const abort = new AbortController();
    this.learning = { abort, done: learn(this.db, { place, repo, commit: v.merged }, checkCommand, abort.signal) };
  }

  /**
   * Runs only the tests that the change affects, to fail sooner than the whole check would. It fills in `v` and says why if they
   * block the change. Anything else, a pass too, is left to the check. `ready` means the setup command need not run again.
   */
  private async early(change: Change, v: Validation, repo: string, place: string, setup: string, command: string, signal: AbortSignal, step: (detail: string) => void): Promise<{ why?: string; ready?: boolean }> {
    const tests = earlyRun(command, (f) => { try { return readFileSync(join(place, f), 'utf8'); } catch { return ''; } });
    if (!tests || await this.fast(repo, v.target, command)) return {};
    const filesOf = async (commit: string) => new Set((await filesAt(repo, commit)).filter(tests.runs));
    const all = await filesOf(v.merged!);
    const picked = (await this.affected(change.id, v.target)).filter((f) => all.has(f));
    if (!picked.length || picked.length > all.size * MOST) return {};

    /** Null if this commit has none of the tests. */
    const run = async (commit: string) => {
      const has = await filesOf(commit), files = picked.filter((f) => has.has(f));
      return files.length ? runChecked(await this.checkout(repo, commit), setup, tests.command(files), signal) : null;
    };
    // A test must have failed. A runner that found no tests or did not start says nothing about the change.
    const fails = (r: CheckResult | null) => !!r?.code && !(setup && r.command === setup) && failures(r.output).length > 0;
    step(`Testing first what it affects: ${picked.length} of ${all.size} test files`);
    const together = await run(v.merged!);
    if (fails(together)) {
      step('An affected test fails. Testing each side by itself');
      const before = await run(v.target);
      const alone = before && before.code !== 0 ? null : await run(change.head);
      // It must fail twice, or it may just be a flaky test.
      if ((!before || before.code === 0) && fails(alone && alone.code !== 0 ? alone : await run(v.merged!))) {
        Object.assign(v, { together, before, alone, early: true });
        return { why: !alone ? 'Fails with the landed code' : alone.code !== 0 ? 'This change fails by itself' : 'Passes by itself, fails with the landed code' };
      }
    } else if (together!.code === 0 && !await isDirty(place)) return { ready: true };
    await this.checkout(repo, v.merged!); // the check starts as clean as without an early run
    return {};
  }

  /** Whether the whole check was quick when it last passed on landed code. */
  private async fast(repo: string, commit: string, command: string) {
    const landed = (await git(repo, ['rev-list', '-n', '200', commit])).trim().split('\n');
    const last = this.db.prepare("SELECT data ->> 'ms' AS ms FROM checks WHERE commit_id IN (SELECT value FROM json_each(?)) AND data ->> 'command' = ? ORDER BY rowid DESC LIMIT 1").get(JSON.stringify(landed), command) as { ms: number } | undefined;
    return !!last && last.ms < FAST_MS;
  }

  private stopLearning() { this.learning.abort.abort(); return this.learning.done; }

  private checkout(repo: string, commit: string) { return checkout(this.home, 'integration', repo, commit); }

  /** A commit that passed is not tested again. A failure is, since it may have been a timeout or a flaky test. `ready`: the setup command has just run. */
  private async check(place: string, commit: string, setup: string, command: string, signal: AbortSignal, ready = false): Promise<CheckResult> {
    signal.throwIfAborted();
    const key = `${setup}\n${command}`;
    const known = this.db.prepare('SELECT data FROM checks WHERE commit_id = ? AND command = ?').get(commit, key) as { data: string } | undefined;
    if (known) return JSON.parse(known.data);
    const result = await runChecked(place, ready ? '' : setup, command, signal);
    if (result.code === 0) this.db.prepare('INSERT INTO checks VALUES (?, ?, ?)').run(commit, key, JSON.stringify(result));
    return result;
  }

  private async block(change: Change, v: Validation, signal: AbortSignal, why: string) {
    if (!v.clash) v.cause = await this.cause(change.id, failures(v.together?.output ?? '').map((f) => f.name));
    signal.throwIfAborted();
    this.save(change.id, v);
    this.engine.setChange(change.id, { state: 'blocked' }, why);
    const theirs = v.conflicts.length > 0 || v.early || v.clash || v.before?.code === 0;
    if (theirs && this.returnable(change.agentId)) this.send(change.id);
  }

  /** Whether a change can still go back to this agent without the user. It counts from the last one that landed or that Orvyn closed. Of the replaced ones, only a closed one says why. */
  private returnable(agentId: string) {
    const rounds = (this.db.prepare(`SELECT count(*) AS n FROM changes c JOIN validations v ON v.change = c.id WHERE c.agent = ? AND v.data ->> 'sentAt' IS NOT NULL
      AND c.id > coalesce((SELECT max(id) FROM changes WHERE agent = ? AND (state = 'landed' OR (state = 'replaced' AND detail <> ''))), 0)`).get(agentId, agentId) as { n: number }).n;
    return rounds < AUTOMATIC_ROUNDS && this.engine.agent(agentId).status !== 'canceled';
  }

  // --- what the user can do ---

  async land(id: number) {
    const change = this.engine.change(id), v = this.validation(id);
    if (change.state !== 'awaiting' || !v?.merged) throw new UserError('This change is not ready to land.');
    const repo = this.engine.project()!.path;
    const now = await target(repo);
    if (now.commit !== v.target) return this.engine.setChange(id, { state: 'submitted' }, 'The landed code moved. Testing again.');
    try { await moveTarget(repo, v.merged, now.ref); } catch (e) { throw new UserError((e as Error).message); }
    await this.engine.landed(id, `Landed as ${v.merged.slice(0, 7)}`);
  }

  async cancel(id: number) {
    if (!['submitted', 'validating', 'awaiting', 'blocked'].includes(this.engine.change(id).state)) throw new UserError('This change is no longer in the queue.');
    this.engine.setChange(id, { state: 'canceled' }, 'Canceled by you');
  }

  /** Gives the agent the evidence, and the landed code to fix it against. */
  send(id: number) {
    const change = this.engine.change(id), v = this.validation(id);
    if (change.state !== 'blocked' || !v) throw new UserError('Only a blocked change has something to send.');
    const failed = v.together ? report(failures(v.together.output), v.before?.code ? failures(v.before.output).map((f) => f.name) : []) : '';
    const evidence = v.clash ? `\`${v.together!.command}\` passes, so no test may cover this:\n\n${v.clash}` : v.conflicts.length
      ? `Git could not merge these files, which now contain conflict markers: ${v.conflicts.join(', ')}. Resolve every marker and keep the intent of both sides.`
      : `\`${v.together!.command}\` fails with exit code ${v.together!.code ?? 'none (it was stopped)'}. ${change.detail}.${v.early ? ` These are only the tests your change affects. The full check, \`${this.engine.project()?.checkCommand}\`, has not run on it yet.` : ''}\n\n${failed ? asData('What fails. Run the command for its whole output', failed) : asData('The end of its output', v.together!.output.slice(-6000))}`;
    this.engine.tell(change.agentId, `Your change #${id} "${change.summary}" is blocked and did not land.\n\nOrvyn has merged the landed code into your worktree, so you can see and test both together.\n\n${evidence}${v.cause ? `\n\n${v.cause}` : ''}\n\n${v.clash
      ? 'Read both sides. If they do not fit together, fix that in your worktree, also in code that is not yours, and add a test that shows it. Then call submit_change, also if nothing needs to change.'
      : 'Fix the cause in your worktree. Do not weaken or delete tests to make them pass. Then call submit_change, also if nothing of yours is left to hand in, and say what you changed.'}`, v.target);
    this.save(id, { ...v, sentAt: Date.now() });
  }

  private validation(id: number): Validation | null {
    const r = this.db.prepare('SELECT data FROM validations WHERE change = ?').get(id) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : null;
  }

  private save(id: number, v: Validation) {
    this.db.prepare('INSERT INTO validations VALUES (?, ?) ON CONFLICT(change) DO UPDATE SET data = excluded.data').run(id, JSON.stringify(v));
  }

  private async details(id: number) {
    const change = this.engine.change(id);
    const repo = this.engine.project()?.path;
    const diff = repo ? await diffText(repo, [`${change.base}..${change.head}`]) : '';
    return { validation: this.validation(id), diff, reports: reportsOf(this.db, id) };
  }

  /** Stops a running test. It starts again next time. */
  async close() {
    this.closed = true;
    const run = this.current;
    run?.abort.abort();
    await run?.done;
    await this.stopLearning();
  }

  routes: Route = async (method, [area, id, action]) => {
    if (area !== 'changes' || !/^\d+$/.test(id ?? '')) return;
    const n = Number(id);
    if (method === 'GET' && !action) return this.details(n);
    if (method !== 'POST') return;
    if (action === 'land') { await this.land(n); return {}; }
    if (action === 'cancel') { await this.cancel(n); return {}; }
    if (action === 'send') { this.send(n); return {}; }
  };
}
