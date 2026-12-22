import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
/** The version of Orvyn the agents work on. Its history is left out, so no answer can be looked up there. */
export const START = '360d206b2ac796c2df8d7d1bad090255807b1121';
const ORVYN = join(import.meta.dirname, '..');
const TASKS = join(import.meta.dirname, 'tasks');
export const tasks = readdirSync(TASKS).sort();
export const instructions = (task: string) => readFileSync(join(TASKS, task, 'task.md'), 'utf8').trim();

export const seeded = (task: string) => existsSync(join(TASKS, task, 'seed.patch'));

const git = (cwd: string, ...args: string[]) => run('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd });

/** A new repository with one commit: the starting version, with the task's bug if it has one. */
export async function prepare(task: string, solved = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-bench-'))), repo = join(root, 'repo');
  mkdirSync(repo);
  await git(ORVYN, 'archive', '-o', join(root, 'start.tar'), START);
  await run('tar', ['xf', join(root, 'start.tar'), '-C', repo]);
  await git(repo, 'init', '-q', '-b', 'main');
  if (seeded(task)) await git(repo, 'apply', join(TASKS, task, 'seed.patch'));
  if (solved) await git(repo, 'apply', join(TASKS, task, 'solution.patch'));
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-qm', 'Start');
  return { root, repo };
}

export type Grade = { hidden: boolean; types: boolean; suite: boolean; failed: string[] };

/** Judges the work in `place` with tests the agent never saw, the compiler, and the tests that were there before, unless `old` is false. */
export async function grade(task: string, place: string, repo: string, old = true): Promise<Grade> {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ORVYN_'))); // cheap mode would change what the tests see
  // The helpers the hidden tests stand on come from the starting version, whatever the agent did to them.
  const helpers = ['test/service.ts', 'test/fake.ts', 'spikes/shared.ts'];
  const check = async (command: string, ...args: string[]) => {
    try { return { ok: true, out: (await run(command, args, { cwd: place, env: clean, maxBuffer: 64 * 1024 * 1024, timeout: 900_000 })).stdout }; } catch (e) {
      const { killed, stdout = '' } = e as { killed?: boolean; stdout?: string };
      if (killed) throw new Error(`${command} ${args[0]} took too long to judge ${task}. That says something about this machine, not about the work.`);
      return { ok: false, out: stdout };
    }
  };
  const types = await check('npx', 'tsc');
  await git(place, 'checkout', 'main', '--', ...helpers);
  copyFileSync(join(TASKS, task, 'hidden.test.ts'), join(place, 'test/hidden.test.ts'));
  const hidden = await check('node', '--test', 'test/hidden.test.ts');
  const before = (await git(repo, 'ls-tree', '--name-only', 'main', 'test/')).stdout.split('\n').filter((f) => f.endsWith('.test.ts'));
  await git(place, 'checkout', 'main', '--', ...before);
  const suite = old ? await check('node', '--test', 'spikes/*.test.ts', ...before) : { ok: true, out: '' };
  const names = (out: string) => [...new Set([...out.matchAll(/^\s*✖ (.+?) \([\d.]+ms\)$/gm)].map((m) => m[1]))];
  return { hidden: hidden.ok, types: types.ok, suite: suite.ok, failed: [...names(hidden.out), ...names(suite.out)] };
}
