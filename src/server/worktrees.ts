import { execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { mkdir, rm, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Hooks off: creating a worktree must not run the repository's own scripts.
export async function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  const { stdout } = await run('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

export async function repoRoot(path: string) {
  if (!isAbsolute(path) || !existsSync(path)) throw new Error('Enter the full path of a folder that exists.');
  const root = await git(path, ['rev-parse', '--show-toplevel']).catch(() => { throw new Error('That folder is not a Git repository.'); });
  await head(root.trim());
  return root.trim();
}

export const head = async (repo: string) =>
  (await git(repo, ['rev-parse', '--verify', 'HEAD']).catch(() => { throw new Error('This repository has no commits yet. Make a first commit, then open it.'); })).trim();

export const isDirty = async (repo: string) => (await git(repo, ['status', '--porcelain'])).trim() !== '';

export async function addWorktree(repo: string, path: string, branch: string, base: string) {
  await mkdir(dirname(path), { recursive: true });
  await git(repo, ['worktree', 'add', '-q', '-b', branch, path, base]);
}

/** Everything the agent changed since its base commit, including new files. */
export async function diff(worktree: string, base: string) {
  // A private index, so looking never changes what the agent sees in `git status`.
  const dir = await mkdtemp(join(tmpdir(), 'orvyn-index-'));
  const env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    await git(worktree, ['read-tree', base], env);
    await git(worktree, ['add', '-A'], env);
    return await git(worktree, ['diff', '--cached', '--no-ext-diff', '--no-textconv', base], env);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Records everything in the worktree as a commit on the agent's branch. Agents never commit; Orvyn does. */
export async function commitAll(worktree: string, message: string) {
  await git(worktree, ['add', '-A']);
  if ((await git(worktree, ['status', '--porcelain'])).trim()) {
    const known = await git(worktree, ['config', 'user.email']).then(() => true, () => false);
    const who = known ? [] : ['-c', 'user.name=Orvyn', '-c', 'user.email=orvyn@localhost'];
    await git(worktree, [...who, 'commit', '-q', '--no-gpg-sign', '-m', message]);
  }
  return head(worktree);
}

/** Deletes the worktree only if the agent left nothing in it. Returns whether it was removed. */
export async function removeIfUnchanged(repo: string, worktree: string, branch: string, base: string) {
  if (existsSync(worktree)) {
    if (await head(worktree) !== base || await diff(worktree, base) !== '') return false;
    // --force also drops ignored files, such as node_modules from the setup command.
    await git(repo, ['worktree', 'remove', '--force', worktree]);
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

/** Runs the project's setup command. The user typed it, so it goes through their shell. */
export const runSetup = (command: string, cwd: string, signal: AbortSignal) => new Promise<void>((ok, fail) => {
  const child = spawn(command, { cwd, shell: true, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = '';
  const stop = () => { try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* already gone */ } };
  const timer = setTimeout(stop, 10 * 60_000);
  signal.addEventListener('abort', stop, { once: true });
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { tail = (tail + d).slice(-2000); });
  child.on('error', fail);
  child.on('close', (code) => {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    if (code === 0) ok(); else fail(new Error(`Setup command failed (${code ?? 'stopped'}): ${tail.trim()}`));
  });
});
