import './standins.ts';
import { LOG } from './standins.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tempRepo } from '../spikes/shared.ts';
import { openDb } from '../src/server/db.ts';
import { Engine } from '../src/server/engine.ts';
import { sessionLibrary, transcript } from '../src/server/sessions.ts';
import { codex } from '../src/server/adapters/codex.ts';
import { claude } from '../src/server/adapters/claude.ts';
import type { SavedSession } from '../src/shared/sessions.ts';

async function setup() {
  const path = realpathSync(tempRepo({ 'test.txt': 'original' }));
  const home = mkdtempSync(join(tmpdir(), 'library-'));
  const db = openDb(':memory:');
  const engine = new Engine({ home, db, adapters: { claude, codex } });
  await engine.openProject(path, '');
  return { path, engine, db };
}

test('only the open repo can supply external sessions, active turns cannot fork', async () => {
  const { engine, path } = await setup();
  const sample: SavedSession = {
    provider: 'claude',
    id: 'one',
    origin: 'Claude Code',
    cwd: path,
    title: 'Test',
    active: true,
    updated: 0,
  };
  let reads = 0;
  const reader = {
    list: async () => ({ sessions: [sample, { ...sample, id: 'other', cwd: tmpdir() }], more: false }),
    history: async () => {
      reads++;
      return { lines: [], truncated: false };
    },
  };
  const lookup = sessionLibrary(engine, { claude: reader, codex: reader });
  assert.deepEqual(await lookup('claude', path), { sessions: [sample], more: false });
  await assert.rejects(lookup('claude', path, 'other', true));
  await assert.rejects(lookup('claude', path, 'one'));
  await assert.rejects(lookup('codex', path, 'one', true));
  await assert.rejects(lookup('claude', tmpdir(), 'one', true));
  assert.equal(reads, 0);
  await lookup('claude', path, 'one', true);
  assert.equal(reads, 1);
});

test('preview omits reasoning, tool payloads and key material', () => {
  const result = transcript([
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', text: 'hidden' },
          { type: 'tool_use', name: 'Edit', input: 'hidden' },
        ],
      },
    },
    { type: 'userMessage', content: [{ type: 'text', text: 'sk-abcdefghijklmnopqrst' }] },
    { type: 'commandExecution', status: 'completed', command: 'hidden' },
  ]);
  assert.deepEqual(
    result.lines.map((l) => l.text),
    ['Edit', '[hidden key]', 'Command · completed'],
  );
});

test('Codex discovery and transcript reads do not create an agent', async () => {
  const { path, engine } = await setup();
  process.env.STANDIN_SESSIONS = path;
  const lookup = sessionLibrary(engine);
  const result = await lookup('codex', path);
  assert.ok('sessions' in result && result.sessions[0]?.id === 'external');
  assert.deepEqual(await lookup('codex', path, 'external', true), {
    lines: [{ kind: 'assistant', text: 'Saved response' }],
    truncated: false,
  });
  assert.equal(engine.agents().length, 0);
});

for (const provider of ['claude', 'codex'] as const)
  test(provider + ' forks once into a fresh worktree and saves the new identity', async (t) => {
    const { path, engine, db } = await setup();
    t.after(() => engine.close());
    const forkId = 'b6aa4aef-96db-48e8-8b22-a7ff783d13a2';
    const id = await engine.createAgent({ provider, forkId, model: 'stand-in', task: 'continue' });
    for (let i = 0; i < 200 && engine.working(id); i++) await new Promise((r) => setTimeout(r, 50));
    const agent = engine.agent(id);
    assert.equal(agent.status, 'completed', agent.activity);
    assert.notEqual(agent.worktree, path);
    const row = db.prepare('SELECT session FROM agents WHERE id=?').get(id)!;
    assert.ok(row.session && row.session !== forkId);
    if (provider === 'codex') assert.ok(readFileSync(LOG, 'utf8').includes('"fork":"' + forkId + '"'));
  });

test('an imported conversation resumes its managed identity after a restart', async (t) => {
  const { db, path } = await setup();
  const { fakeAdapter } = await import('./fake.ts');
  const fake = fakeAdapter('claude');
  const home = mkdtempSync(join(tmpdir(), 'session-resume-'));
  const options = { db, home, adapters: { claude: fake.adapter, codex } };
  const first = new Engine(options);
  const id = await first.createAgent({ forkId: 'saved', model: 'm', task: 'continue', provider: 'claude' });
  async function wait(n: number) {
    for (let i = 0; i < 200 && !fake.opened[n]?.sent.length; i++) await new Promise((r) => setTimeout(r, 20));
    return fake.opened[n].o;
  }
  const original = await wait(0);
  assert.equal(original.forkId, 'saved');
  original.onEvent({ type: 'turn_ended', outcome: 'completed' });
  first.close();
  const second = new Engine(options);
  t.after(() => second.close());
  assert.equal(second.project()?.path, path);
  second.message(id, 'next');
  const resumed = await wait(1);
  assert.equal(resumed.resumeId, 'session-1');
  assert.equal(resumed.forkId, undefined);
});
