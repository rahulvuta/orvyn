import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { busyClaude, codexActivity, watchSessions } from '../src/server/session-watch.ts';
import type { SavedSession } from '../src/shared/sessions.ts';

test('Claude status follows a live process and ignores malformed registry entries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-status-'));
  const file = join(dir, process.pid + '.json');
  writeFileSync(join(dir, '123456789.json'), '{');
  writeFileSync(join(dir, 'other.json'), JSON.stringify({ pid: process.pid, sessionId: 'other', status: 'busy' }));
  for (const status of ['busy', 'idle']) {
    writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: 'one', status }));
    assert.deepEqual([...(await busyClaude(dir))], status === 'busy' ? ['one'] : []);
  }
});

test('Codex uses the latest saved turn marker only for a matching rollout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-status-'));
  const path = join(root, 'rollout-test-thread.jsonl');
  const session: SavedSession = { id: 'thread', updated: 0, active: false, title: '', provider: 'codex', origin: '', cwd: root };
  const event = (type: string) => appendFileSync(path, JSON.stringify({ type: 'event_msg', payload: { type } }) + '\n');
  event('task_started');
  await codexActivity(session, path, join(root, 'elsewhere'));
  assert.equal(session.updated, 0);
  await codexActivity(session, path, root);
  assert.equal(session.active, true);
  assert.ok(session.updated > 0);
  event('task_complete');
  appendFileSync(path, '{"type":"event_msg"');
  const next = { ...session, active: false };
  await codexActivity(next, path, root);
  assert.equal(next.active, false);
});

test('watchers report only provider names and collapse bursts', { timeout: 8000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'orvyn-watch-'));
  for (const name of ['projects', 'sessions']) mkdirSync(join(root, name));
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    process.env[key] = root;
  }
  const seen: string[] = [];
  const stop = watchSessions((p) => seen.push(p));
  t.after(stop);
  // FSEvents can miss writes made before the OS finishes registering the stream.
  // Retry separated bursts, giving each one time to coalesce.
  for (let attempt = 0; attempt < 4 && seen.length < 2; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const [dir, provider] of [['projects', 'claude'], ['sessions', 'codex']]) {
      if (seen.includes(provider)) continue;
      for (let i = 0; i < 3; i++) appendFileSync(join(root, dir, 'private.jsonl'), '{}\n');
    }
    await new Promise((resolve) => setTimeout(resolve, 1100));
  }
  assert.deepEqual(seen.sort(), ['claude', 'codex']);
});
