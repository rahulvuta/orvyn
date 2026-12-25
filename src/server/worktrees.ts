import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { CheckResult, Target } from '../shared/types.ts';

const run = promisify(execFile);

// Hooks off: creating a worktree must not run the repository's own scripts.
export async function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  const { stdout } = await run('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** A diff with headers the page can parse, whatever the user's git settings say. */
export const diffText = (cwd: string, args: string[], env: Record<string, string> = {}) =>
  git(cwd, ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/', ...args], env);

export async function repoRoot(path: string) {
  if (!isAbsolute(path) || !existsSync(path)) throw new Error('Enter the full path of a folder that exists.');
  const root = await git(path, ['rev-parse', '--show-toplevel']).catch(() => { throw new Error('That folder is not a Git repository.'); });
  await head(root.trim());
  return root.trim();
}

export const head = async (repo: string) =>
  (await git(repo, ['rev-parse', '--verify', 'HEAD']).catch(() => { throw new Error('This repository has no commits yet. Make a first commit, then open it.'); })).trim();

export const isDirty = async (repo: string) => (await git(repo, ['status', '--porcelain'])).trim() !== '';

let last: Promise<unknown> = Promise.resolve();
/**
 * Adds or removes a worktree. Git fails when it meets one that another command is still making, so they take turns.
 * shortcut: one line for all repositories, checkout included; give each repository its own if large ones hold others up.
 */
export function changeWorktrees(repo: string, args: string[]) {
  const next = last.then(() => git(repo, ['worktree', ...args]));
  last = next.catch(() => {});
  return next;
}

export async function addWorktree(repo: string, path: string, branch: string, base: string) {
  await mkdir(dirname(path), { recursive: true });
  await changeWorktrees(repo, ['add', '-q', '-b', branch, path, base]);
}

const indexes = new Set<string>();
// Orvyn can quit at any moment, also while Git works in one of them.
process.on('exit', () => { for (const dir of indexes) rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

/** Gives Git a private index, so looking never changes what the agent sees in `git status`. */
async function withIndex<T>(work: (env: { GIT_INDEX_FILE: string }) => Promise<T>) {
  const dir = mkdtempSync(join(tmpdir(), 'orvyn-index-'));
  indexes.add(dir);
  try { return await work({ GIT_INDEX_FILE: join(dir, 'index') }); } finally {
    await rm(dir, { recursive: true, force: true });
    indexes.delete(dir);
  }
}

/** Everything the agent changed since its base commit, including new files. */
export const diff = (worktree: string, base: string) => withIndex(async (env) => {
  await git(worktree, ['read-tree', base], env);
  await git(worktree, ['add', '-A'], env);
  return diffText(worktree, ['--cached', base], env);
});

/** What the worktree holds now, unsubmitted work included, as a commit on no branch. Git drops it by itself later. */
export const snapshot = (worktree: string, base: string) => withIndex(async (env) => {
  await git(worktree, ['read-tree', base], env);
  await git(worktree, ['add', '-A'], env);
  const tree = (await git(worktree, ['write-tree'], env)).trim();
  return (await git(worktree, [...await identity(worktree), 'commit-tree', '--no-gpg-sign', '-p', base, '-m', 'Unsubmitted work', tree])).trim();
});

/** The files an agent changed since its base commit, as they are now. Removed ones are left out. */
export async function changedFiles(worktree: string, base: string): Promise<{ path: string; text: string }[]> {
  const list = async (...args: string[]) => (await git(worktree, [...args, '-z'])).split('\0').filter(Boolean);
  const paths = new Set([...await list('diff', '--name-only', '--diff-filter=d', base), ...await list('ls-files', '--others', '--exclude-standard')]);
  return Promise.all([...paths].map(async (path) => ({ path, text: await readFile(join(worktree, path), 'utf8').catch(() => '') })));
}

/** True if the worktree holds more than what was handed in, brought up to date with the landed code. */
export async function hasMore(worktree: string, submitted: string, landed: string) {
  const tree = await git(worktree, ['merge-tree', '--write-tree', submitted, landed]).then((s) => s.trim(), () => null);
  return !tree || await diff(worktree, tree) !== '';
}

const identity = async (cwd: string) =>
  await git(cwd, ['config', 'user.email']).then(() => true, () => false) ? [] : ['-c', 'user.name=Orvyn', '-c', 'user.email=orvyn@localhost'];

/** Merges a commit into the checked-out one. On a conflict the markers are left in the files listed. */
export async function merge(cwd: string, commit: string, message: string): Promise<string[]> {
  try {
    await git(cwd, [...await identity(cwd), 'merge', '-q', '--no-ff', '--no-gpg-sign', '-m', message, commit]);
    return [];
  } catch (e) {
    const files = (await git(cwd, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter(Boolean);
    if (!files.length) throw e; // not a conflict
    return files;
  }
}

/** Git's own merge of two commits as a new commit, made without a worktree. `commit` is missing if these files conflict. */
export async function combine(repo: string, a: string, b: string): Promise<{ commit?: string; conflicts: string[] }> {
  let clean = true;
  const out = await git(repo, ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', a, b]).catch((e) => { if (e.code !== 1) throw e; clean = false; return e.stdout as string; });
  const [tree, ...conflicts] = out.split('\0').filter(Boolean);
  if (!clean) return { conflicts };
  return { commit: (await git(repo, [...await identity(repo), 'commit-tree', '--no-gpg-sign', '-p', a, '-p', b, '-m', 'Preview', tree])).trim(), conflicts };
}

/** The one of two commits that has the other in it, or else a new commit with what both hold. */
export async function withBoth(repo: string, a: string, b: string) {
  const has = (one: string, two: string) => git(repo, ['merge-base', '--is-ancestor', two, one]).then(() => true, () => false);
  if (await has(b, a)) return b;
  if (await has(a, b)) return a;
  const { commit } = await combine(repo, a, b);
  if (!commit) return b;
  // It is on no branch, so without this Git would delete it after some weeks.
  await git(repo, ['update-ref', `refs/orvyn/bases/${commit}`, commit]);
  return commit;
}

/** Whether a new file cannot go there: something is there, in any letter case, or a link or a file stands where a folder has to be. */
export async function taken(repo: string, commit: string, path: string) {
  const want = path.toLowerCase();
  return (await git(repo, ['ls-tree', '-r', '-t', '-z', commit])).split('\0').filter(Boolean).some((entry) => {
    const name = entry.slice(entry.indexOf('\t') + 1), low = name.toLowerCase();
    return low === want || (want.startsWith(`${low}/`) && (!entry.startsWith('040000 ') || !path.startsWith(`${name}/`)));
  });
}

/** A commit with one more file, built in a private index, so that Orvyn never writes to disk by a name an agent chose. '' if the path is taken. */
export async function addFile(repo: string, commit: string, path: string, text: string) {
  if (await taken(repo, commit, path)) return '';
  return withIndex(async (env) => {
    const hashing = run('git', ['hash-object', '-w', '--stdin'], { cwd: repo });
    hashing.child.stdin!.on('error', () => {}).end(text); // if Git is gone early, its exit says why
    const blob = (await hashing).stdout.trim();
    await git(repo, ['read-tree', commit], env);
    await git(repo, ['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], env);
    const tree = (await git(repo, ['write-tree'], env)).trim();
    return (await git(repo, [...await identity(repo), 'commit-tree', '--no-gpg-sign', '-p', commit, '-m', 'Assumption', tree])).trim();
  });
}

/** Every file in a commit. */
export const filesAt = async (repo: string, commit: string) => (await git(repo, ['ls-tree', '-r', '-z', '--name-only', commit])).split('\0').filter(Boolean);

/** One of Orvyn's private worktrees for this repository, set to exactly one commit. */
export async function checkout(home: string, kind: 'integration' | 'preview', repo: string, commit: string) {
  const place = join(home, 'worktrees', `${kind}-${createHash('sha256').update(repo).digest('hex').slice(0, 12)}`);
  if (!existsSync(place)) {
    await changeWorktrees(repo, ['prune']);
    await changeWorktrees(repo, ['add', '-q', '--detach', place, commit]);
  }
  await git(place, ['reset', '-q', '--hard', commit]);
  // shortcut: ignored files such as node_modules stay for speed, so a check that trusts stale build output could be fooled. Use `clean -x` if that happens.
  await git(place, ['clean', '-fdq']);
  return place;
}

const merging = (worktree: string) => git(worktree, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).then(() => true, () => false);

/** Files still holding conflict markers from a merge that Orvyn started. */
export async function unresolved(worktree: string) {
  if (!await merging(worktree)) return [];
  return (await git(worktree, ['grep', '-l', '-z', '-E', '^(<<<<<<<|>>>>>>>) ']).catch(() => '')).split('\0').filter(Boolean);
}

export const INTEGRATION = 'refs/heads/orvyn/integration';

/** Whether a commit has another one in its history. */
export const contains = (repo: string, commit: string, ancestor: string) => git(repo, ['merge-base', '--is-ancestor', ancestor, commit]).then(() => true, () => false);

/** The landed code: Orvyn's branch, or the user's own commit while that branch holds nothing extra. */
export async function target(repo: string): Promise<Target & { ref: string | null }> {
  const mine = await head(repo);
  const ref = (await git(repo, ['rev-parse', '-q', '--verify', INTEGRATION]).catch(() => '')).trim() || null;
  if (!ref || await contains(repo, mine, ref)) return { commit: mine, landed: false, behind: 0, ref };
  return { commit: ref, landed: true, behind: Number(await git(repo, ['rev-list', '--count', `${ref}..${mine}`])), ref };
}

/** Moves Orvyn's branch, only if it is still where `from` says. */
export async function moveTarget(repo: string, to: string, from: string | null) {
  const list = await git(repo, ['worktree', 'list', '--porcelain']);
  const open = list.split('\n\n').find((w) => w.includes(`branch ${INTEGRATION}`));
  if (open) throw new Error(`orvyn/integration is checked out in ${open.split('\n')[0].replace('worktree ', '')}. Switch that folder to another branch first.`);
  await git(repo, ['update-ref', '-m', 'Orvyn landed a change', INTEGRATION, to, from ?? '0'.repeat(40)]);
}

/** Records everything in the worktree as a commit on the agent's branch. Agents never commit; Orvyn does. */
export async function commitAll(worktree: string, message: string) {
  await git(worktree, ['add', '-A']);
  // A merge resolved to exactly what was there before changes no file. Left open, the same conflict would come back every time.
  if ((await git(worktree, ['status', '--porcelain'])).trim() || await merging(worktree)) {
    await git(worktree, [...await identity(worktree), 'commit', '-q', '--no-gpg-sign', '-m', message]);
  }
  return head(worktree);
}

/** Deletes the worktree only if the agent left nothing in it. Returns whether it was removed. */
export async function removeIfUnchanged(repo: string, worktree: string, branch: string, base: string) {
  if (existsSync(worktree)) {
    if (await head(worktree) !== base || await diff(worktree, base) !== '') return false;
    // --force also drops ignored files, such as node_modules from the setup command.
    await changeWorktrees(repo, ['remove', '--force', worktree]);
  }
  await git(repo, ['branch', '-D', branch]).catch(() => {});
  return true;
}

const exists = (p: string) => { try { lstatSync(p); return true; } catch { return false; } };

/** True if writing `path` really lands inside `root`, following symlinks. The worktree's Git link is off limits. */
export function writesInside(root: string, path: string) {
  let existing = resolve(root, path);
  const missing: string[] = [];
  while (!exists(existing)) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  let real: string;
  try { real = join(realpathSync(existing), ...missing); } catch { return false; } // a dangling link can point anywhere
  const inside = relative(realpathSync(root), real);
  return inside !== '' && !isAbsolute(inside) && inside.split(sep)[0] !== '..' && inside.split(sep)[0].toLowerCase() !== '.git';
}

/** Runs a command the user typed in the project settings, through their shell. Stops everything it started. */
export const runCommand = (command: string, cwd: string, signal: AbortSignal, env: Record<string, string> = {}) => new Promise<CheckResult>((ok, fail) => {
  const started = Date.now();
  const child = spawn(command, { cwd, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0', ...env } });
  let output = '';
  const stop = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ } };
  const timer = setTimeout(() => { output += '\nStopped after 10 minutes.'; stop(); }, 10 * 60_000);
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop, { once: true });
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => { output = (output + d).slice(-20_000); });
  child.on('error', fail);
  // `exit`, not `close`: something left running in the background would hold the output open.
  child.on('exit', (code) => setTimeout(() => {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    stop();
    ok({ command, code, output: output.trim(), ms: Date.now() - started });
  }, 50));
});

/** The setup command, if there is one, and then the command, unless the setup fails. The result is that of whichever ran last. */
export async function runChecked(place: string, setup: string, command: string, signal: AbortSignal): Promise<CheckResult> {
  signal.throwIfAborted();
  let result: CheckResult | undefined;
  if (setup) result = await runCommand(setup, place, signal);
  if (!result || result.code === 0) result = await runCommand(command, place, signal);
  signal.throwIfAborted();
  return result;
}

/** Why a run of `runChecked` says nothing about the tests, or ''. */
export const unusable = (r: CheckResult, setup: string) => (setup && r.command === setup && r.code !== 0 ? 'The setup command failed.' : r.code === null ? 'The tests were stopped before they finished.' : '');

export async function runSetup(command: string, cwd: string, signal: AbortSignal) {
  const { code, output } = await runCommand(command, cwd, signal);
  if (code !== 0) throw new Error(`Setup command failed (${code ?? 'stopped'}): ${output.slice(-2000)}`);
}
