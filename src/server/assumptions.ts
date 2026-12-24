import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Assumption, Overlap } from '../shared/impact.ts';
import type { Agent, CheckResult } from '../shared/types.ts';
import { asData } from './data.ts';
import { earlyRun } from './early.ts';
import { UserError, type Engine } from './engine.ts';
import { gitText } from './extract.ts';
import { asTheAgentSees, bare, failures, place, report } from './failures.ts';
import { tool, type Tool } from './mcp.ts';
import { FLAKY, type Job, type Pair } from './previews.ts';
import { addFile, checkout, combine, runChecked, snapshot, taken, target, unusable } from './worktrees.ts';

const TOOL = 'state_assumption';
/** A longer test is not a tiny one. */
const MAX_TEST = 4000;

/** The input of the tool. */
export type Stated = { about: string; path?: string; test?: string; withdraw?: boolean };

export const assumptionTools = (engine: Engine): Record<string, Tool> => ({
  [TOOL]: tool({
    description: 'When Orvyn says that your code uses what another agent is changing: if your code relies on how that code works today, before their change, state it as one tiny test, for example of the unit it returns. The test has to pass on the code as it was before either of you began, so do not test their change or your own new code. If your code is already written for their change, state nothing. Orvyn runs it in the background, on the code as it was and with the other\'s unlanded work, and you hear of it only if it breaks or cannot be used. Call it again to replace it. Withdraw it if the change is meant and you adapt.',
    input: {
      about: z.string().min(1).max(500).describe('The id, or the unique name, of what the overlap says you use'),
      path: z.string().optional().describe('Where the test file would live, since its imports are relative to it. A new test file, from the root of the repository'),
      test: z.string().optional().describe(`The text of that file, at most ${MAX_TEST} characters`),
      withdraw: z.boolean().optional().describe('Take back what you stated about it'),
    },
    writes: true,
    run: (agent, stated) => engine.assume(agent, stated),
  }),
});

/** One test as an agent stated it. A replaced or withdrawn one stays, with `stated` 0, so that the same text is not told again. */
type Row = { by_agent: string; of_agent: string; id: string; hash: string; name: string; path: string; test: string; stated: number; key: string; data: string; evidence: string; open: number; told: number };
type Evidence = { command: string; report: string };
type Verdict = Pick<Assumption, 'state' | 'names' | 'why'> & { evidence?: Evidence };
/** What a verdict depends on besides the test itself. `head` holds the unlanded work of the agent that changes. */
type Run = { repo: string; landed: string; setup: string; command: string; head: string };

const BROKEN = 1, DISCARDED = 2;
const none = (why: string): Verdict => ({ state: 'none', names: [], why });
const discarded = (why: string, evidence?: Evidence): Verdict => ({ state: 'discarded', names: [], why, evidence });
const NEVER_RUN: Verdict = { state: 'waiting', names: [], why: '' };

const jobId = (r: Row) => JSON.stringify([r.by_agent, r.of_agent, r.id, r.hash]);
const narrowed = (repo: string, commit: string, command: string) => earlyRun(command, (f) => { try { return gitText(repo, commit, f); } catch { return ''; } });
/** Plain names only: nothing a shell, a glob or Git reads as more than a name, and no folder that is not the project's own code. */
const plainPath = (path: string) => path.length <= 200 && path.split('/').every((p) => /^[\w@+.-]+$/.test(p) && !/^(\.\.?|\.git\.*|node_modules)$/i.test(p));

/**
 * Runs what one agent says its code needs, with the unlanded work of the agent that changes it, in the line of `Previews`.
 * The test was written by an agent, so its path is checked and its text only ever reaches the preview worktree, through Git.
 */
export class Assumptions {
  private engine: Engine;
  private db: DatabaseSync;
  private home: string;
  private running: () => string;
  private changed: () => void;
  private said: string;

  constructor(o: { engine: Engine; db: DatabaseSync; home: string; /** The job that runs now. */ running: () => string; /** Something was stated or withdrawn. */ changed: () => void }) {
    this.engine = o.engine; this.db = o.db; this.home = o.home; this.running = o.running; this.changed = o.changed;
    // `open` as for previews: 0 the overlap ended, 1 shown, 2 the verdict is from before, so it shows as waiting. `told` adds BROKEN and DISCARDED.
    this.db.exec('CREATE TABLE IF NOT EXISTS assumptions (by_agent TEXT NOT NULL REFERENCES agents(id), of_agent TEXT NOT NULL REFERENCES agents(id), id TEXT NOT NULL, hash TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL, test TEXT NOT NULL, stated INTEGER NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, evidence TEXT NOT NULL, open INTEGER NOT NULL, told INTEGER NOT NULL, PRIMARY KEY (by_agent, of_agent, id, hash))');
    o.engine.assumptions = () => this.open();
    o.engine.assume = (a, stated) => this.state(a, stated);
    this.said = JSON.stringify(this.open());
  }

  /** What the message about an overlap asks of the agent that relies, for what it has not stated yet. */
  ask(agentId: string, overlaps: Overlap[], landed: string) {
    const project = this.engine.project();
    const open = overlaps.filter((o) => o.how === 'uses' && o.agents[0] === agentId && !this.db.prepare('SELECT 1 FROM assumptions WHERE by_agent = ? AND of_agent = ? AND id = ?').get(...o.agents, o.id));
    // Only if the tool would take it.
    if (!open.length || !landed || !project?.checkCommand || !this.engine.allows(this.engine.agent(agentId), TOOL) || !narrowed(project.path, landed, project.checkCommand)) return '';
    return `\n\nDoes your code rely on how these work today, before the other's change? Then state that with ${TOOL}, as one tiny test for each that passes on the code as it was, and Orvyn runs it against the other's work. If your code is already written for their change, skip this.\n\n${asData('What your code uses', [...new Set(open.map((o) => o.id))].slice(0, 8).join('\n'))}`;
  }

  /** Marks what is shown with these pairs, and gives for each pair the tests that have to run. */
  look(repo: string, landed: string, setup: string, command: string, pairs: Pair[]): Job[][] {
    const found = pairs.map((pair) => pair.overlaps.filter((o) => o.how === 'uses').flatMap((o) => {
      const row = this.db.prepare('SELECT * FROM assumptions WHERE by_agent = ? AND of_agent = ? AND id = ? AND stated').get(...o.agents, o.id) as Row | undefined;
      return row ? [{ row, work: pair.work[pair.agents.indexOf(row.of_agent)], agents: pair.agents }] : [];
    }));
    this.db.prepare('UPDATE assumptions SET open = 0 WHERE by_agent IN (SELECT id FROM agents WHERE project = ?)').run(repo);
    return found.map((of) => of.flatMap(({ row, work, agents }): Job[] => {
      const key = JSON.stringify([landed, work.tree, setup, command, row.path]), tested = row.key === key;
      this.db.prepare('UPDATE assumptions SET open = ? WHERE by_agent = ? AND of_agent = ? AND id = ? AND hash = ?').run(tested || row.open === 1 ? 1 : 2, row.by_agent, row.of_agent, row.id, row.hash);
      if (tested) return [];
      const run = (signal: AbortSignal) => this.judge({ repo, landed, setup, command, head: work.head }, row, signal)
        .catch((e) => none(`Orvyn could not test this: ${e.message}`))
        .then((verdict) => () => this.save(row, key, verdict));
      return [{ id: jobId(row), key, agents, run }];
    }));
  }

  /** Its work landed or is gone. The rows stay for later. */
  drop(agentId: string) { this.db.prepare('UPDATE assumptions SET open = 0 WHERE by_agent = ? OR of_agent = ?').run(agentId, agentId); }

  /** The broken ones this agent has a part in. */
  words(agentId: string) {
    return this.rows('a.open = 1 AND (a.by_agent = ? OR a.of_agent = ?)', agentId, agentId).filter((r) => (JSON.parse(r.data) as Verdict).state === 'broken').map((r) => this.message(agentId, r, JSON.parse(r.data), JSON.parse(r.evidence)));
  }

  announce() {
    const assumptions = this.open(), now = JSON.stringify(assumptions);
    if (now === this.said) return;
    this.said = now;
    this.engine.announce({ kind: 'assumptions', assumptions });
  }

  private rows(where: string, ...args: string[]) {
    return this.db.prepare(`SELECT a.* FROM assumptions a JOIN agents g ON g.id = a.by_agent WHERE a.stated AND g.project = ? AND ${where} ORDER BY a.rowid`).all(this.engine.project()?.path ?? '', ...args) as Row[];
  }

  private open(): Assumption[] {
    return this.rows('a.open').map((r) => ({ by: r.by_agent, of: r.of_agent, id: r.id, name: r.name, ...(r.open === 1 ? JSON.parse(r.data) as Verdict : NEVER_RUN), testing: this.running() === jobId(r), path: r.path, test: r.test }));
  }

  /** The tool. Everything in `stated` comes from a model. */
  private async state(agent: Agent, { about, path = '', test = '', withdraw }: Stated) {
    const used = () => {
      const all = this.engine.overlaps().filter((o) => o.how === 'uses' && o.agents[0] === agent.id);
      const byId = all.filter((o) => o.id === about), found = byId.length ? byId : all.filter((o) => o.name === about);
      if (!found.length) throw new UserError('No open overlap says that your code uses that. State something only about what a message about an overlap named.');
      const ids = [...new Set(found.map((o) => o.id))];
      if (ids.length > 1) throw new UserError(`More than one has that name. Give the id.\n${asData('The ids', ids.join('\n'))}`);
      return found;
    };
    const retire = (o: Overlap) => this.db.prepare('UPDATE assumptions SET stated = 0 WHERE stated AND by_agent = ? AND of_agent = ? AND id = ?').run(...o.agents, o.id).changes;
    const overlaps = used();
    if (withdraw) {
      if (!overlaps.map(retire).some(Boolean)) throw new UserError('You have stated nothing about that.');
      this.changed();
      return 'Withdrawn.';
    }
    if (!test.trim()) throw new UserError('Give the text of the test.');
    if (test.length > MAX_TEST) throw new UserError(`Make the test shorter than ${MAX_TEST} characters. It only has to show one thing you need.`);
    if (test.includes('\0')) throw new UserError('The test is not text.');
    if (!plainPath(path)) throw new UserError('Give the path of a new test file from the root of the repository, such as test/total.test.ts: letters, digits and _ - . @ + only, with no .. and not in .git or node_modules.');

    const project = this.engine.project()!, { commit: landed } = await target(project.path);
    const tests = project.checkCommand ? narrowed(project.path, landed, project.checkCommand) : null;
    if (!tests) throw new UserError('There is no check command that Orvyn can narrow to one test file, so it cannot run this. Go on without it.');
    if (!tests.runs(path)) throw new UserError('The check command does not run a file at that path. Name it like the other test files and put it where they are.');
    const commits = [landed];
    for (const id of new Set([agent.id, ...overlaps.map((o) => o.agents[1])])) {
      const { worktree, base } = this.engine.agent(id);
      if (worktree) commits.push(await snapshot(worktree, base).catch(() => { throw new UserError('Files are being written right now. Try again.'); }));
    }
    for (const commit of commits) if (await taken(project.path, commit, path)) throw new UserError('Something is at that path already, or a folder on the way is a link or a file. Give a new file.');

    // All of that took a while.
    const now = used();
    if (this.engine.project()?.path !== project.path) throw new UserError('The project changed.');
    const hash = createHash('sha256').update(test).digest('hex');
    for (const o of now) {
      retire(o);
      this.db.prepare("INSERT INTO assumptions VALUES (?, ?, ?, ?, ?, ?, ?, 1, '', ?, '', 1, 0) ON CONFLICT(by_agent, of_agent, id, hash) DO UPDATE SET stated = 1, name = excluded.name, path = excluded.path, open = 2")
        .run(...o.agents, o.id, hash, o.name, path, test, JSON.stringify(NEVER_RUN));
    }
    this.changed();
    return `Stored. Orvyn runs it in the background, on the code as it was and with the work of ${now.map((o) => this.engine.agent(o.agents[1]).name).join(' and ')}. You hear of it only if it breaks or cannot be used.`;
  }

  private async judge({ repo, landed, setup, command, head }: Run, { of_agent, path, test }: Row, signal: AbortSignal): Promise<Verdict> {
    if (!command) return none('Set a check command to have it tested.');
    // Read from the landed code: an agent's own package.json must not change what command runs.
    const tests = narrowed(repo, landed, command);
    if (!tests) return none('The check command is not one Orvyn can narrow to one test file.');
    if (!tests.runs(path)) return discarded('The check command does not run a file at its path any more.');
    const only = tests.command([path]);
    const run = async (commit: string) => {
      signal.throwIfAborted();
      return runChecked(await checkout(this.home, 'preview', repo, commit), setup, only, signal);
    };
    const failed = (r: CheckResult, found = failures(r.output)) => ({ command: r.command, report: found.length ? report(found) : asTheAgentSees(r.output.slice(-6000)) });

    const before = await addFile(repo, landed, path, test);
    if (!before) return discarded('The landed code has something at its path now.');
    const clean = await run(before);
    if (clean.code !== 0) return discarded(unusable(clean, setup) || 'It already fails on the code as it was, so it says nothing about the change.', failed(clean));

    const side = await combine(repo, landed, head), name = this.engine.agent(of_agent).name;
    if (!side.commit) return none(`The work of ${name} conflicts with the landed code in ${side.conflicts.join(', ')}.`);
    const after = await addFile(repo, side.commit, path, test);
    if (!after) return none(`${name} has something at its path now.`);
    const first = await run(after);
    if (first.code === 0) return { state: 'holds', names: [], why: '' };
    if (unusable(first, setup)) return none(unusable(first, setup));
    const again = await run(after);
    if (unusable(again, setup)) return none(unusable(again, setup));
    const named = (r: CheckResult) => new Map(failures(r.output).map((f) => [place(f.name), f]));
    const one = named(first), two = named(again), twice = [...two.keys()].filter((n) => one.has(n));
    if (again.code === 0 || ((one.size || two.size) && !twice.length)) return none(FLAKY);
    const still = await run(before);
    if (still.code !== 0) return none(unusable(still, setup) || FLAKY);
    return { state: 'broken', names: twice.length ? [...new Set(twice.map(bare))] : [path], why: '', evidence: failed(again, twice.map((n) => two.get(n)!)) };
  }

  private save(row: Row, key: string, { evidence, ...verdict }: Verdict) {
    const where = [row.by_agent, row.of_agent, row.id, row.hash];
    // The last failure stays for later, also once it holds again.
    this.db.prepare('UPDATE assumptions SET key = ?, data = ?, evidence = coalesce(?, evidence), open = 1 WHERE by_agent = ? AND of_agent = ? AND id = ? AND hash = ?').run(key, JSON.stringify(verdict), evidence ? JSON.stringify(evidence) : null, ...where);
    const news = verdict.state === 'broken' ? BROKEN : verdict.state === 'discarded' ? DISCARDED : 0;
    // Once for each, also after a restart.
    if (!news || !this.db.prepare(`UPDATE assumptions SET told = told | ${news} WHERE by_agent = ? AND of_agent = ? AND id = ? AND hash = ? AND stated AND NOT told & ${news}`).run(...where).changes) return;
    // Quiet, like a preview. A test that cannot be used is only its author's business.
    for (const id of news === BROKEN ? [row.by_agent, row.of_agent] : [row.by_agent]) if (this.engine.agent(id).status !== 'canceled') this.engine.tell(id, this.message(id, row, verdict, evidence), undefined, false);
  }

  private message(me: string, row: Row, { state, why }: Verdict, evidence?: Evidence) {
    const by = this.engine.agent(row.by_agent), of = this.engine.agent(row.of_agent), mine = me === by.id, other = mine ? of : by;
    const test = asData('What was assumed, and how it failed', [`About: ${row.id}`, `${other.name} works on: ${other.title}`, `${row.path}:\n${row.test}`, evidence && `Command: ${evidence.command}\n\n${evidence.report}`].filter(Boolean).join('\n\n'));
    if (state === 'discarded') return `The test you stated about what your code needs cannot be used. ${why} You are ${by.name}.\n\n${test}\n\nIf you still need it, state it again with ${TOOL}: it has to pass on the code as it was before either of you began.`;
    const what = mine
      ? `${of.name}'s unlanded work breaks what you said your code needs. You are ${by.name}. Your test passes on the landed code and fails with their work.`
      : `Your unlanded work breaks what ${by.name} said their code needs. You are ${of.name}. Their test passes on the landed code and fails with your work.`;
    return `${what}\n\n${test}\n\nThis only informs: nothing is blocked and nothing was handed in, and the merge line stays the only gate. If the change is meant, ${by.name} adapts and replaces or withdraws the assumption with ${TOOL}. If not, ${of.name} keeps what is needed. Agree through send_message, if you have that tool.`;
  }
}
