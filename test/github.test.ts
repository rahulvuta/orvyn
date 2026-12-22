import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import type { GitHub } from '../src/shared/types.ts';
import type { Engine } from '../src/server/engine.ts';
import { checksOf, githubRoutes, repoOf } from '../src/server/github.ts';
import { git, tempRepo } from '../spikes/shared.ts';

const PATH = process.env.PATH;
const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
afterEach(() => { process.env.PATH = PATH; });

/** A repository, and a stand-in `gh` that writes down how it was called. Each answer is a shell command. */
function stage(o: { remote?: string | null; prs?: string; branch?: string; compare?: string; patience?: number } = {}) {
  const repo = tempRepo({ 'a.ts': 'one' }), bin = mkdtempSync(join(tmpdir(), 'orvyn-gh-')), calls = join(bin, 'calls');
  if (o.remote !== null) git(repo, 'remote', 'add', 'origin', o.remote ?? 'https://someone:secret-word@github.com/acme/shop.git');
  symlinkSync(realGit, join(bin, 'git'));
  const answer = (a: typeof o) => {
    writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$*" in\n"pr list"*) ${a.prs ?? "echo '[]'"};;\n*/branches/*) ${a.branch ?? 'exit 1'};;\n*/compare/*) ${a.compare ?? 'exit 1'};;\n*) exit 1;;\nesac\n`);
    chmodSync(join(bin, 'gh'), 0o755);
  };
  answer(o);
  process.env.PATH = `${bin}:/bin:/usr/bin`;
  const ask = async () => await githubRoutes({ engine: { project: () => ({ path: repo }) } as unknown as Engine, patience: o.patience })('GET', ['github'], {}) as GitHub;
  const branch = async () => { const r = await ask(); assert.equal(r.problem, null); return r.problem === null ? r.branch : null; };
  return { repo, bin, answer, ask, branch, calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []), head: () => git(repo, 'rev-parse', 'HEAD').trim() };
}
const at = (sha: string, name = 'main') => `echo '${JSON.stringify({ name, sha })}'`;
const missing = "echo 'gh: Not Found (HTTP 404)' >&2; exit 1";

test('only the owner and name are taken from a GitHub address', () => {
  for (const url of ['https://github.com/acme/shop.git', 'https://user:pw@github.com/acme/shop', 'git@github.com:acme/shop.git', 'ssh://git@github.com/acme/shop.git', 'ssh://git@ssh.github.com:443/acme/shop.git\n']) assert.equal(repoOf(url), 'acme/shop', url);
  for (const url of ['https://gitlab.com/acme/shop.git', 'https://github.com.evil.test/acme/shop', 'https://evil.test/github.com/acme/shop', '/srv/github.com/acme/shop.git', 'https://notgithub.com/acme/shop']) assert.equal(repoOf(url), undefined, url);
});

test('the branch is compared with where GitHub has it now', async () => {
  const t = stage();
  const first = t.head();
  t.answer({ branch: at(first) });
  assert.deepEqual(await t.branch(), { name: 'main', remote: 'main', published: true, ahead: 0, behind: 0 });
  git(t.repo, 'commit', '-q', '--allow-empty', '-m', 'mine');
  assert.deepEqual(await t.branch(), { name: 'main', remote: 'main', published: true, ahead: 1, behind: 0 });
  git(t.repo, 'commit', '-q', '--allow-empty', '-m', 'more');
  const later = t.head();
  git(t.repo, 'reset', '-q', '--hard', first);
  t.answer({ branch: at(later) });
  assert.deepEqual(await t.branch(), { name: 'main', remote: 'main', published: true, ahead: 0, behind: 2 });

  const unknown = 'f'.repeat(40);
  t.answer({ branch: at(unknown), compare: `echo '{"ahead":0,"behind":3}'` });
  assert.deepEqual(await t.branch(), { name: 'main', remote: 'main', published: true, ahead: 0, behind: 3 });
  t.answer({ branch: at(unknown), compare: missing });
  assert.deepEqual(await t.branch(), { name: 'main', remote: 'main', published: true, ahead: null, behind: null });
  t.answer({ branch: missing });
  assert.equal((await t.branch())?.published, false);
  t.answer({ branch: at(first, 'trunk') });
  assert.equal((await t.branch())?.published, false, 'an answer for a renamed branch is not about this one');
  git(t.repo, 'checkout', '-q', '--detach');
  assert.equal(await t.branch(), null);
});

test('a branch with another name on GitHub is looked up under that name', async () => {
  const t = stage();
  git(t.repo, 'checkout', '-q', '-b', 'local');
  git(t.repo, 'config', 'branch.local.remote', 'origin');
  git(t.repo, 'config', 'branch.local.merge', 'refs/heads/feat/cart');
  t.answer({ branch: at(t.head(), 'feat/cart') });
  assert.deepEqual(await t.branch(), { name: 'local', remote: 'feat/cart', published: true, ahead: 0, behind: 0 });
  assert.match(t.calls().at(-1)!, /branches\/feat%2Fcart /);
});

test('pull requests come with their checks, and only reading commands are used', async () => {
  const pr = (number: number, more: object) => ({ number, title: `PR ${number}`, headRefName: 'main', isCrossRepository: false, isDraft: false, statusCheckRollup: [], ...more });
  const t = stage({ prs: `cat <<'X'\n${JSON.stringify([pr(2, { isCrossRepository: true }), pr(1, { isDraft: true, statusCheckRollup: [{ name: 'test', workflowName: 'CI', status: 'COMPLETED', conclusion: 'FAILURE' }] })])}\nX\n`, branch: at('f'.repeat(40)), compare: `echo '{"ahead":0,"behind":1}'` });
  const r = await t.ask();
  assert.ok(r.problem === null);
  assert.deepEqual(r.pulls, [
    { number: 2, title: 'PR 2', branch: 'main', mine: false, draft: false, checks: [] },
    { number: 1, title: 'PR 1', branch: 'main', mine: true, draft: true, checks: [{ name: 'CI / test', result: 'failed' }] },
  ]);
  assert.doesNotMatch(JSON.stringify([r, t.calls()]), /secret-word/);
  assert.equal(t.calls().length, 3);
  for (const c of t.calls()) assert.match(c, /^(pr list --repo github\.com\/acme\/shop --state open |api --hostname github\.com --method GET repos\/acme\/shop\/)/);
});

test('checks are judged by their latest run', () => {
  const run = (name: string, status: string, conclusion: string, startedAt = '2026-01-01T00:00:00Z') => ({ name, workflowName: 'CI', status, conclusion, startedAt });
  assert.deepEqual(checksOf([
    run('again', 'COMPLETED', 'SUCCESS', '2026-01-02T00:00:00Z'), run('again', 'COMPLETED', 'CANCELLED'),
    run('skipped', 'COMPLETED', 'SKIPPED'), run('slow', 'IN_PROGRESS', ''), run('late', 'COMPLETED', 'TIMED_OUT'),
    { context: 'deploy', state: 'PENDING' }, { context: 'lint', state: 'ERROR' }, { context: 'docs', state: 'SUCCESS' },
  ]).map((c) => `${c.name}: ${c.result}`), ['CI / again: passed', 'CI / skipped: passed', 'CI / slow: pending', 'CI / late: failed', 'deploy: pending', 'lint: failed', 'docs: passed']);
});

test('when GitHub cannot be asked, it says why', async () => {
  const why = async (o: Parameters<typeof stage>[0]) => (await stage(o).ask()).problem;
  const fails = (text: string, code = 1) => `echo '${text}' >&2; exit ${code}`;
  assert.match((await why({ remote: null }))!, /no remote on github\.com/);
  assert.match((await why({ remote: 'https://gitlab.com/acme/shop.git' }))!, /no remote on github\.com/);
  assert.match((await why({ prs: fails('To get started with GitHub CLI, please run:  gh auth login', 4) }))!, /not signed in/);
  assert.match((await why({ prs: fails('HTTP 401: Bad credentials (https://api.github.com/graphql)') }))!, /not signed in/);
  assert.match((await why({ prs: fails('error connecting to api.github.com') }))!, /could not be reached/);
  assert.match((await why({ prs: fails('GraphQL: Could not resolve to a Repository with the name') }))!, /does not show this repository/);
  assert.match((await why({ branch: fails('error connecting to api.github.com') }))!, /could not be reached/);
  assert.match((await why({ prs: 'exec sleep 30', patience: 300 }))!, /did not answer within 0\.3 seconds/);
  const odd = await why({ prs: fails(`odd ghp_${'a'.repeat(30)}`) });
  assert.match(odd!, /gh failed: odd \[hidden key\]/);
  const none = stage();
  rmSync(join(none.bin, 'gh'));
  process.env.PATH = none.bin;
  assert.match((await none.ask()).problem!, /not installed/);
});
