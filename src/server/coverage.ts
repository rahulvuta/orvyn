import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ts } from 'ts-morph';
import type { Affected, SymbolChange } from '../shared/impact.ts';
import { declarations, readCommit } from './extract.ts';
import { startJob } from './workers.ts';
import { runCommand } from './worktrees.ts';

type Run = { dir: string; place: string; repo: string; commit: string };
/** Which test files ran each piece of code, by its id in the graph. */
export type Ran = Record<string, string[]>;
/** What Node writes. The first range of a function is all of it, with how often it was called. */
type Script = { url: string; functions: { functionName: string; ranges: { startOffset: number; endOffset: number; count: number }[] }[] };

const MAX_BYTES = 64 * 1024 * 1024;
const MAX_READ_MS = 30_000;
const TEST_FILE = /[.\-_](test|spec)\.[cm]?[jt]sx?$/;

/** Where the functions of one file are, in the text that is in Git. */
function functionsOf(path: string, text: string) {
  const sf = ts.createSourceFile(`/${path}`, text, ts.ScriptTarget.ESNext, true);
  const { nodes, owner } = declarations(sf, path, () => true);
  const functions: { at: ts.SignatureDeclaration; start: number; body: number }[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isFunctionLike(n) && 'body' in n && n.body) functions.push({ at: n, start: n.getStart(sf), body: (n.body as ts.Node).getStart(sf) });
    ts.forEachChild(n, visit);
  };
  visit(sf);
  const all = [...nodes.values()];
  return {
    isTest: TEST_FILE.test(path) || all.some((n) => n.kind === 'test'),
    /** The node that a function which ran belongs to, or the whole file if what ran is not the text in Git. */
    find(name: string, start: number, end: number): string | undefined {
      name = name.replace(/^[gs]et /, '').split('.').at(-1)!;
      // `() => x as T` ends after `x` for Node, which runs it without the types.
      const found = functions.find(({ at, ...f }) => f.start <= start && start < f.body && (at.end === end || (f.body < end && end < at.end && /^(!|\s*(as|satisfies)\b)/.test(text.slice(end, end + 100))))
        && (!at.name || !ts.isIdentifier(at.name) || at.name.text === name));
      if (!found) return all.some((n) => (n.kind === 'function' || n.kind === 'class') && n.name.split('.').at(-1) === name) ? path : undefined;
      let at: ts.Node | undefined = found.at;
      while (at && !owner.has(at)) at = at.parent;
      if (at) return owner.get(at);
      // A route's handler written in place. Its own node needs the whole program to find, so this counts for its file.
      const call = found.at.parent;
      return ts.isCallExpression(call) && call.arguments[0] && ts.isStringLiteralLike(call.arguments[0]) && call.arguments[0].text.startsWith('/') ? path : undefined;
    },
  };
}

/**
 * Reads what a check left in the folder. Every process wrote a file for each of its threads. A thread that loaded a
 * single test file ran for it, and so did the threads without one if their process loaded no other. One that loaded several,
 * as with a runner that does not separate them, says nothing about which test did what.
 * shortcut: a process that a test starts is left out, as nothing in its file names its parent. Mark each process through NODE_OPTIONS if those tests matter, once it is sure that this cannot change a check.
 */
export function readCoverage({ dir, place, repo, commit }: Run): Ran {
  const { texts } = readCommit(repo, commit);
  const root = realpathSync(place) + sep;
  const files = new Map<string, ReturnType<typeof functionsOf>>();
  const processes = new Map<string, { tests: Set<string>; ran: Set<string> }[]>();
  for (const name of readdirSync(dir)) {
    const pid = /^coverage-(\d+)-/.exec(name)?.[1];
    if (!pid) continue;
    let scripts: Script[];
    try {
      if (statSync(join(dir, name)).size > MAX_BYTES) continue;
      scripts = JSON.parse(readFileSync(join(dir, name), 'utf8')).result ?? [];
    } catch { continue; } // stopped while it was writing
    const thread = { tests: new Set<string>(), ran: new Set<string>() };
    processes.set(pid, [...processes.get(pid) ?? [], thread]);
    for (const { url, functions } of scripts) {
      if (url.startsWith('node:')) continue;
      let full: string;
      try { full = url.startsWith('file:') ? fileURLToPath(url) : url; } catch { continue; }
      if (!full.startsWith(root)) continue;
      const path = full.slice(root.length).replaceAll(sep, '/');
      const text = texts.get(path);
      if (text === undefined) continue; // a package, or something that was built
      const file = files.get(path) ?? functionsOf(path, text);
      files.set(path, file);
      if (file.isTest) { thread.tests.add(path); continue; } // of course it ran itself
      for (const { functionName, ranges: [whole] } of functions) {
        const id = whole.count > 0 && file.find(functionName, whole.startOffset, whole.endOffset);
        if (id) thread.ran.add(id);
      }
    }
  }
  const found = new Map<string, Set<string>>();
  for (const threads of processes.values()) for (const { tests, ran } of threads) {
    const [test, ...more] = tests.size ? tests : new Set(threads.flatMap((t) => [...t.tests]));
    if (test && !more.length) for (const id of ran) found.set(id, (found.get(id) ?? new Set()).add(test));
  }
  return Object.fromEntries([...found].map(([id, tests]) => [id, [...tests].sort()]));
}

/** Replaces what is known about the project's tests with what this run shows. */
async function record(db: DatabaseSync, run: Run, signal: AbortSignal) {
  let ran: Ran = {};
  const job = startJob<Ran>(new URL('./coverage-reader.ts', import.meta.url), run, (r) => { ran = r; });
  const stop = () => { void job.stop(); };
  const until = AbortSignal.any([signal, AbortSignal.timeout(MAX_READ_MS)]);
  until.addEventListener('abort', stop, { once: true });
  if (until.aborted) stop();
  try { await job.done; } finally { until.removeEventListener('abort', stop); }
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM coverage WHERE project = ?').run(run.repo);
    const add = db.prepare('INSERT INTO coverage VALUES (?, ?, ?, ?)');
    for (const [id, tests] of Object.entries(ran)) add.run(run.repo, id, run.commit, JSON.stringify(tests));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/**
 * Runs a check that has just passed once more, now with Node writing down what each test runs, and keeps that. It is a run of
 * its own because counting makes code that computes a lot up to 20 times slower, which could turn a check that passes into one
 * that runs out of time. Nothing depends on how it ends: without a good run the record before stays. It never fails.
 * shortcut: the folder has no limit, about 2 MB for each Node process. Watch its size if a project starts thousands.
 */
export async function learn(db: DatabaseSync, run: Omit<Run, 'dir'>, command: string, signal: AbortSignal) {
  if (process.env.NODE_V8_COVERAGE) return; // the user measures already, or this is a check inside a check
  let dir = '';
  try {
    dir = await mkdtemp(join(tmpdir(), 'orvyn-coverage-'));
    const { code } = await runCommand(command, run.place, signal, { NODE_V8_COVERAGE: dir });
    if (code === 0 && !signal.aborted) await record(db, { dir, ...run }, signal);
  } catch { /* the graph does without it */ } finally {
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

/** The test files that ran any of these the last time all tests passed. `id` is one that each of them ran. */
export const testsThatRan = (db: DatabaseSync, project: string, ids: string[]) => db.prepare(`
  SELECT t.value AS test, min(c.node) AS id, c.commit_id AS "commit" FROM coverage c, json_each(c.tests) t
  WHERE c.project = ? AND c.node IN (SELECT value FROM json_each(?)) GROUP BY t.value ORDER BY t.value LIMIT 200`)
  .all(project, JSON.stringify(ids.flatMap((id) => [id, id.split('#')[0]]))) as { test: string; id: string; commit: string }[];

/** Tests that ran what changed and that the compiler does not link to it. */
export function moreTests(db: DatabaseSync, project: string, changes: SymbolChange[], linked: Affected[]): Affected[] {
  const changed = changes.filter((c) => c.change !== 'added'), known = new Set(linked.map((t) => t.file));
  return testsThatRan(db, project, changed.map((c) => c.id)).filter((r) => !known.has(r.test)).map((r) => ({
    id: r.test, name: posix.basename(r.test), kind: 'file', file: r.test, line: 1, steps: 1, via: changed.find((c) => c.id === r.id || c.file === r.id)!.name, edited: false, ran: true,
  }));
}
