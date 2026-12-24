import { LOG } from './standins.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setup, until } from './service.ts';

// Which variables are denied depends on yours, so this file sets its own. The adapters read them when an agent opens.
for (const name of Object.keys(process.env)) if (!['PATH', 'HOME', 'TMPDIR', 'STANDIN_LOG'].includes(name)) delete process.env[name];
Object.assign(process.env, { MY_API_KEY: 'x', GH_TOKEN: 'x', SSH_AUTH_SOCK: '/x', DATABASE_URL: 'postgres://me:pw@db/x', PLAIN: 'x', GIT_AUTHOR_NAME: 'x', SITE: 'https://example.test/a@b' });

const settings = () => readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);

async function team() {
  const t = await setup({ adapters: true });
  const start = (task: string, role: string) => t.engine.createAgent({ provider: 'claude', model: 'stand-in', task, role: t.team.roles.current(role) });
  after(() => t.engine.close());
  return { ...t, start };
}

test("a Claude agent's commands are sandboxed, and a read-only role cannot write in its worktree", async () => {
  const t = await team();
  for (const [role, more] of [['worker', false], ['architect', true]] as const) {
    const id = await t.start('nothing', role);
    await t.status(id, more ? 'completed' : 'blocked'); // a writer that hands nothing in is left blocked
    const cwd = t.engine.agent(id).worktree!;
    const started = settings();
    assert.deepEqual(started.settings.sandbox, {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      filesystem: {
        denyWrite: [join(cwd, '.git'), join(t.repo, '.git'), ...(more ? [cwd] : [])],
        denyRead: [join(t.home, 'guests')],
      },
      credentials: {
        preset: 'standard',
        files: ['.ssh', '.aws', '.config/gh', '.config/gcloud', '.config/git/credentials', '.git-credentials', '.netrc', '.npmrc', '.pypirc', '.kube', '.docker/config.json', '.claude.json', '.claude/.credentials.json', '.codex/auth.json', 'Library/Keychains']
          .map((p) => ({ path: `~/${p}`, mode: 'deny' })),
        envVars: ['ORVYN_AGENT_TOKEN', 'MY_API_KEY', 'GH_TOKEN', 'SSH_AUTH_SOCK', 'DATABASE_URL'].map((name) => ({ name, mode: 'deny' })),
      },
      network: { allowLocalBinding: true },
    });
    // The file tools are not in the sandbox, so rules keep them out of the same places.
    for (const rule of ['Read(~/.ssh/**)', 'Read(~/.netrc)', `Read(/${join(t.home, 'guests')}/**)`]) assert.ok(started.denied.includes(rule), rule);
    assert.equal(started.denied.includes('Write'), more);
  }
});

test('a host the sandbox asks about reaches you as its own kind of request', async () => {
  const t = await team();
  const id = await t.start('reach registry.example.test', 'architect');
  await until('an approval', async () => (await t.engine.state()).approvals.length);
  const [a] = (await t.engine.state()).approvals;
  assert.deepEqual([a.kind, a.action, a.cwd], ['network', 'registry.example.test', t.engine.agent(id).worktree]);
  t.engine.decide(a.id, { allow: false });
  await t.status(id, 'completed');
});
