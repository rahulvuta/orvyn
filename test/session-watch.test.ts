import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { busyClaude, claudeFiles, codexActivity, watchSessions } from '../src/server/session-watch.ts';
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

test('Claude subagents carry their name and whether they are still at work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-subagents-')), dir = join(root, 'some-project', 'one', 'subagents');
  mkdirSync(dir, { recursive: true });
  const says = (role: string, content: unknown, stop_reason?: string) => ({ type: role, message: { role, content, stop_reason } });
  const uses = (name: string, id: string) => says('assistant', [{ type: 'tool_use', name, id }], 'tool_use');
  const result = (id: string) => says('user', [{ type: 'tool_result', tool_use_id: id }]);
  let at = Date.now() / 1000 - 100;
  const add = (id: string, lines: object[], meta: object | null, quiet = 0) => {
    const path = join(dir, `agent-${id}.jsonl`);
    writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n{"type":"assis');
    if (meta) writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify(meta));
    at++;
    utimesSync(path, at - quiet, at - quiet);
  };
  add('busy', [says('user', 'go'), uses('Bash', 'x')], { description: 'Still at it' });
  add('waiting', [uses('Bash', 'x'), result('x')], { description: 'Got a result' });
  add('answered', [says('assistant', [{ type: 'text', text: 'Done.' }], 'end_turn')], { description: 'Said so' });
  add('handed', [uses('SubagentHandback', 'h'), result('h')], { agentType: 'Explore', finished: true });
  add('again', [uses('SubagentHandback', 'h'), result('h'), says('user', 'One more thing')], { description: 'Given more', finished: true });
  add('copy', [uses('Bash', 'x')], null);
  add('killed', [uses('Bash', 'x')], { description: 'Never ended' }, 40 * 60);
  add('old', [uses('Bash', 'x')], { description: 'Yesterday' }, 86_400);
  const found = await claudeFiles(new Set(['one', 'none']), root);
  assert.deepEqual([...found.keys()], ['one']);
  assert.deepEqual(found.get('one')!.agents.map((a) => [a.id, a.title, a.active, a.done]), [
    ['old', 'Yesterday', false, false], ['killed', 'Never ended', false, false], ['busy', 'Still at it', true, false], ['waiting', 'Got a result', true, false],
    ['answered', 'Said so', false, true], ['handed', 'Explore', false, true], ['again', 'Given more', true, true], ['copy', '', false, false],
  ]);
  assert.equal((await claudeFiles(new Set(['two']), root)).size, 0);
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
