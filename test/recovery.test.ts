import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tempRepo, git } from '../spikes/shared.ts';
import { claudeSummary, codexSummary, commits, commitFiles, rollout } from '../src/server/recovery.ts';

test('Claude counts each model message once and includes cache reads and writes', () => {
  const message = {
    id: 'same',
    usage: { input_tokens: 120, cache_read_input_tokens: 10, cache_creation_input_tokens: 3, output_tokens: 42 },
  };
  const row = claudeSummary('s', [
    { type: 'assistant', message },
    { type: 'assistant', message },
  ]);
  assert.deepEqual(row.usage, { input: 133, cached: 10, output: 42 });
  assert.equal(claudeSummary('s', []).usage, undefined);
});
test('Claude recovers confirmed task states without leaking raw tool inputs', () => {
  const call = (id: string, name: string, input: object) => ({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name, id, input }] },
  });
  const answer = (id: string, content: string, is_error = false) => ({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] },
  });
  const row = claudeSummary('s', [
    call('a', 'TaskCreate', { subject: 'Update fixtures' }),
    answer('a', 'Task #4 created successfully: Update fixtures'),
    call('b', 'TaskUpdate', { taskId: '4', status: 'completed' }),
    answer('b', 'Updated'),
    call('c', 'TaskUpdate', { taskId: '4', status: 'pending' }),
    answer('c', 'failed', true),
    call('d', 'Bash', { command: 'npm install secret-string' }),
    answer('d', 'secret-string'),
    call('e', 'TodoWrite', { todos: [{ content: 'Still waiting', status: 'pending' }] }),
    answer('e', 'done'),
  ]);
  assert.deepEqual(
    row.actions.filter((e) => e.kind === 'task').map((e) => e.state),
    ['pending', 'completed'],
  );
  assert.ok(!JSON.stringify(row).includes('secret-string'));
});
test('Codex only reads matching local rollouts, takes the latest cumulative report and confirms plan updates', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orvyn-history-'));
  const path = join(root, 'rollout-abc.jsonl');
  const token = (n: number) => ({
    type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: { input_tokens: n, cached_input_tokens: 3, output_tokens: 7 } } },
  });
  const plan = (call_id: string, status: string) => ({
    type: 'response_item',
    payload: {
      type: 'function_call',
      name: 'update_plan',
      call_id,
      arguments: JSON.stringify({ plan: [{ step: 'Run tests', status }] }),
    },
  });
  const log = [
    { type: 'session_meta', payload: { id: 'abc' } },
    token(10),
    plan('a', 'completed'),
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'a', output: 'Plan updated' } },
    token(40),
    plan('b', 'pending'),
  ];
  writeFileSync(path, log.map((x) => JSON.stringify(x)).join('\n') + '\n{"partial"');
  const data = await rollout('abc', path, root);
  assert.deepEqual(data.usage, { input: 40, cached: 3, output: 7 });
  assert.equal(data.tasks?.[0].state, 'completed');
  assert.deepEqual(await rollout('wrong', path, root), {});
  assert.deepEqual(await rollout('abc', path, join(root, 'outside')), {});
});
test('a completed turn is distinct from a completed task', () => {
  const row = codexSummary(
    'id',
    [
      {
        status: 'completed',
        items: [
          { type: 'userMessage', content: [{ type: 'text', text: 'Fix checkout' }] },
          { type: 'commandExecution', command: 'git log --private', exitCode: 0, status: 'completed' },
          { type: 'mcpToolCall', server: 'docs', tool: 'read' },
          { type: 'exitedReviewMode', review: 'OK' },
        ],
      },
    ],
    true,
  );
  assert.deepEqual(
    row.actions.map((a) => a.kind),
    ['request', 'tool', 'mcp', 'review', 'turn'],
  );
  assert.ok(!JSON.stringify(row).includes('--private'));
  assert.equal(row.partial, true);
  assert.equal(row.usage, undefined);
});
test('Git recovery reads HEAD history without changing the checkout', async () => {
  const path = tempRepo({ 'a.ts': 'hello' });
  const before = git(path, 'status', '--porcelain');
  const log = await commits(path);
  assert.match(await commitFiles(path, log[0].hash), /a\.ts/);
  await assert.rejects(commitFiles(path, 'HEAD'));
  assert.equal(log[0].hash, git(path, 'rev-parse', 'HEAD').trim());
  assert.equal(git(path, 'status', '--porcelain'), before);
});
