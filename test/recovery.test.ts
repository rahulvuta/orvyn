import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tempRepo, git } from '../spikes/shared.ts';
import { claudeSummary, codexSummary, commits, commitDiff, rollout } from '../src/server/recovery.ts';
import { sessionLane } from '../src/shared/recovery.ts';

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
test('a desktop checklist moves on step by step, and files and commits are kept', () => {
  const uses = (...calls: [string, object][]) => ({ type: 'assistant', message: { content: calls.map(([name, input], i) => ({ type: 'tool_use', name, id: name + i, input })) } });
  const plan = 'mcp__ccd_turn__update_plan';
  const working = [
    { type: 'user', message: { content: '<system-reminder>x</system-reminder>' } },
    { type: 'user', message: { content: 'Fix the cart' } },
    uses([plan, { intro: 'I will fix it.', items: ['Read', 'Fix', 'Test', 'Push'].map((content, i) => ({ content, status: i ? 'pending' : 'in_progress' })) }]),
    uses([plan, { advance: true }], ['Edit', { file_path: '/repo/src/cart.ts' }], ['Write', { file_path: '/elsewhere/note.md' }]),
    uses([plan, { done: [2], start: 4 }], ['Bash', { command: 'cd /repo && git commit -m x' }]),
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'Bash1', content: '[main 1a2b3c4] Fix the cart\n 1 file changed' }] } },
  ];
  const states = (row: ReturnType<typeof claudeSummary>) => row.actions.filter((a) => a.kind === 'task').map((a) => a.state);
  const open = claudeSummary('s', working, '/repo');
  assert.deepEqual(states(open), ['completed', 'completed', 'pending', 'in_progress']);
  assert.equal(open.last, 'open');
  assert.deepEqual([open.files, open.commits], [['src/cart.ts'], ['1a2b3c4']]);
  assert.deepEqual(open.actions.filter((a) => a.kind === 'request').map((a) => a.text), ['Fix the cart']);
  const ended = claudeSummary('s', [...working, { type: 'assistant', message: { content: [{ type: 'text', text: 'Pushed.' }] } }], '/repo');
  assert.deepEqual([ended.last, states(ended)], ['done', ['completed', 'completed', 'pending', 'completed']]);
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
  assert.deepEqual([log[0].files, log[0].added, log[0].removed], [1, 1, 0]);
  assert.match(await commitDiff(path, log[0].hash), /^diff --git a\/a\.ts b\/a\.ts[\s\S]*\+hello/);
  await assert.rejects(commitDiff(path, 'HEAD'));
  assert.equal(log[0].hash, git(path, 'rev-parse', 'HEAD').trim());
  assert.equal(git(path, 'status', '--porcelain'), before);
});

test('a turn that ended normally finishes a session, even with steps left unchecked', () => {
  const old = Date.now() - 3_600_000;
  assert.equal(sessionLane(false, old, 'done', 1), 'done');
  assert.equal(sessionLane(false, old, 'open', 1), 'planned');
  assert.equal(sessionLane(false, old, 'open', 0), 'planned');
  assert.equal(sessionLane(false, old, undefined, 1), 'planned');
  assert.equal(sessionLane(false, old, 'failed', 0), 'blocked');
  assert.equal(sessionLane(false, Date.now(), 'open', 1), 'running');
  assert.equal(sessionLane(true, old, 'done', 1), 'running');
});
