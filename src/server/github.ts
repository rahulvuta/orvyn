import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { GitHub, PullRequest } from '../shared/types.ts';
import { redact, UserError, type Engine } from './engine.ts';
import type { Route } from './http.ts';
import { git, head } from './worktrees.ts';

const MAX_PULLS = 50;

/** Why GitHub's state is not available, in words for the user. */
class Unavailable extends Error { missing = false; }

/** The user's own `gh`, which keeps its sign-in to itself. Every call here only reads: keep it so. */
const gh = (args: string[], patience: number) => new Promise<string>((ok, fail) => {
  // Not in the repository, and with every answer spelled out, so its settings cannot point `gh` elsewhere.
  const env = { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_DEBUG: '', NO_COLOR: '1' };
  execFile('gh', args, { cwd: tmpdir(), env, timeout: patience, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 }, (e, stdout, stderr) => {
    if (!e) return ok(stdout);
    const said = stderr.trim();
    const why = e.code === 'ENOENT' ? 'GitHub\'s command line tool, gh, is not installed. Get it from cli.github.com, then refresh.'
      : e.killed ? `GitHub did not answer within ${patience / 1000} seconds.`
      : (e.code as unknown) === 4 || /HTTP 401|gh auth login/.test(said) ? 'gh is not signed in to GitHub. Run gh auth login in a terminal, then refresh.'
      : /error connecting|dial tcp|no such host|network is unreachable|connection (refused|reset)|TLS handshake/i.test(said) ? 'GitHub could not be reached. Check your internet connection.'
      : /Could not resolve to a Repository/i.test(said) ? 'GitHub does not show this repository to the account gh is signed in with.'
      : `gh failed: ${redact(said).slice(0, 300) || e.code}`;
    fail(Object.assign(new Unavailable(why), { missing: /HTTP 404/.test(said) }));
  });
});

/** "owner/name" from a remote's address, and nothing else of it, because it can hold a password. */
// shortcut: knows github.com only, ask `gh` for its hosts if someone uses GitHub Enterprise or an SSH alias.
export const repoOf = (url: string) => /^(?:(?:https?|ssh|git):\/\/)?(?:[^@/]+@)?(?:www\.|ssh\.)?github\.com(?::\d+\/|[:/])\/?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim())?.[1];

/** The branch that is checked out, and where it lives on GitHub: its own remote, else `origin`, else any other. */
async function here(repo: string) {
  const local = (await git(repo, ['symbolic-ref', '-q', '--short', 'HEAD']).catch(() => '')).trim() || null;
  const [remote, ref] = local ? (await git(repo, ['for-each-ref', '--format=%(upstream:remotename) %(upstream:remoteref)', `refs/heads/${local}`])).trim().split(' ') : [];
  const remotes = (await git(repo, ['remote'])).split('\n').filter(Boolean);
  for (const name of new Set([remote, 'origin', ...remotes])) {
    if (!name || !remotes.includes(name)) continue;
    const found = repoOf(await git(repo, ['remote', 'get-url', name]));
    if (found) return { repo: found, local, branch: name === remote && ref ? ref.replace('refs/heads/', '') : local };
  }
  throw new Unavailable('This repository has no remote on github.com.');
}

/** Asks GitHub itself where the branch is, since the copy Git keeps is only as new as the last fetch. */
async function compare(path: string, at: { repo: string; branch: string }, call: (...args: string[]) => Promise<string>) {
  const api = (rest: string, jq: string) => call('api', '--hostname', 'github.com', '--method', 'GET', `repos/${at.repo}/${rest}`, '--jq', jq).then((s) => JSON.parse(s));
  const found = await api(`branches/${encodeURIComponent(at.branch)}`, '{name: .name, sha: .commit.sha}').catch((e) => { if (e.missing) return null; throw e; });
  if (found?.name !== at.branch) return { published: false, ahead: 0, behind: 0 }; // GitHub answers for a renamed branch with its new name
  const mine = await head(path);
  if (found.sha === mine) return { published: true, ahead: 0, behind: 0 };
  const counts = await git(path, ['rev-list', '--left-right', '--count', `${mine}...${found.sha}`]).catch(() => null);
  if (counts) { const [ahead, behind] = counts.trim().split(/\s+/).map(Number); return { published: true, ahead, behind }; }
  // GitHub has commits that are not here. It can only count them if it knows our commit.
  const theirs = await api(`compare/${mine}...${found.sha}?per_page=1`, '{ahead: .behind_by, behind: .ahead_by}').catch((e) => { if (e.missing) return { ahead: null, behind: null }; throw e; });
  return { published: true, ...theirs };
}

type RawCheck = { name?: string; workflowName?: string; status?: string; conclusion?: string; startedAt?: string; context?: string; state?: string };

/** The latest run of each check, judged the way `gh pr checks` does. */
// shortcut: `gh` does not say what started a run, so of two runs with one name only the later counts; it also lists at most 100 checks.
export function checksOf(raw: RawCheck[]): PullRequest['checks'] {
  const latest = new Map<string, RawCheck>();
  for (const c of raw) {
    const key = `${c.workflowName ?? ''}/${c.name ?? c.context}`, old = latest.get(key);
    if (!old || (c.startedAt ?? '') >= (old.startedAt ?? '')) latest.set(key, c);
  }
  return [...latest.values()].map((c) => {
    const result = c.context !== undefined ? c.state : c.status === 'COMPLETED' ? c.conclusion : '';
    return {
      name: [c.workflowName, c.name ?? c.context].filter(Boolean).join(' / '),
      result: ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(result ?? '') ? 'passed' : ['ERROR', 'FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(result ?? '') ? 'failed' : 'pending',
    };
  });
}

/** What GitHub says now about the open project. Nothing is kept or asked again by itself. */
export const githubRoutes = ({ engine, patience = 15_000 }: { engine: Engine; patience?: number }): Route => async (method, [area]): Promise<GitHub | undefined> => {
  if (method !== 'GET' || area !== 'github') return;
  const project = engine.project();
  if (!project) throw new UserError('Open a repository first.');
  const call = (...args: string[]) => gh(args, patience);
  try {
    const { repo, local, branch } = await here(project.path);
    const pulls = JSON.parse(await call('pr', 'list', '--repo', `github.com/${repo}`, '--state', 'open', '--limit', String(MAX_PULLS + 1), '--json', 'number,title,headRefName,isCrossRepository,isDraft,statusCheckRollup')) as Record<string, any>[];
    return {
      problem: null, repo, at: Date.now(), more: pulls.length > MAX_PULLS,
      branch: local && branch ? { name: local, remote: branch, ...await compare(project.path, { repo, branch }, call) } : null,
      pulls: pulls.slice(0, MAX_PULLS).map((p) => ({ number: p.number, title: p.title, branch: p.headRefName, mine: p.headRefName === branch && !p.isCrossRepository, draft: p.isDraft, checks: checksOf(p.statusCheckRollup ?? []) })),
    };
  } catch (e) {
    if (e instanceof Unavailable) return { problem: e.message };
    throw e;
  }
};
