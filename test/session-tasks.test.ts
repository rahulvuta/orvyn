import './standins.ts';
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, openSync, realpathSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tempRepo } from '../spikes/shared.ts';
import { claudeWork, codexWork } from '../src/server/session-tasks.ts';
import { sessionLibrary } from '../src/server/sessions.ts';
import type { SavedSession, SessionTask } from '../src/shared/sessions.ts';

const ID = '11111111-2222-4333-8444-555555555555';
let calls = 0;
/** A tool call of the main agent and what came back, as Claude Code saves them. */
const call = (name: string, input: object, content = 'ok', more: { error?: boolean; result?: object; id?: string } = {}) => {
  const id = more.id ?? 'toolu_' + ++calls;
  return [
    { parentUuid: null, isSidechain: false, type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } },
    { parentUuid: null, isSidechain: false, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: more.error }] }, toolUseResult: more.result },
  ];
};
const ends = () => ({ parentUuid: null, isSidechain: false, type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } });
const plan = (...steps: [string, string][]) => call('mcp__desk__update_plan', { items: steps.map(([content, status]) => ({ content, status })) });
const lines = (rows: unknown[]) => rows.flat().map((r) => (typeof r === 'string' ? r : JSON.stringify(r)) + '\n').join('');
const brief = (tasks?: SessionTask[]) => tasks?.map((t) => [t.title, t.state, t.by?.id ?? t.by?.name ?? 'main']);

function claudeHome() {
  const root = mkdtempSync(join(tmpdir(), 'claude-tasks-')), project = join(root, 'some-project'), log = join(project, ID + '.jsonl');
  mkdirSync(join(project, ID, 'subagents'), { recursive: true });
  /** One subagent's files, last written `quiet` minutes ago. */
  const agent = (id: string, meta: object | null, done: boolean, quiet: number) => {
    const path = join(project, ID, 'subagents', `agent-${id}.jsonl`), at = Date.now() / 1000 - quiet * 60;
    writeFileSync(path, lines([done ? ends() : call('Bash', {})[0]]));
    if (meta) writeFileSync(path.replace('.jsonl', '.meta.json'), JSON.stringify(meta));
    utimesSync(path, at, at);
  };
  const tasks = async (live = true) => (await claudeWork(new Map([[ID, live]]), root)).get(ID)?.tasks;
  return { root, log, agent, tasks };
}

test('a Claude session shows every task it lists and every one it handed over, also finished ones', async () => {
  const { log, agent, tasks, root } = claudeHome();
  writeFileSync(log, lines([
    plan(['Read the code', 'in_progress'], ['Fix the total', 'pending'], ['Drop this', 'pending']),
    call('mcp__desk__update_plan', { advance: true }),
    ends(), // checks off the step it was on
    // The app saves what it sent beside the conversation. That is not a second call.
    { type: 'api-request-blob', message: plan(['Never said', 'pending'])[0].message },
    '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"TodoWrite","id":"x"',
    { ...plan(['Of a subagent', 'pending'])[0], isSidechain: true },
    plan(['Write the test', 'in_progress'], ['Update the docs', 'pending']),
    call('mcp__desk__update_plan', { items: [{ content: 'Refused', status: 'pending' }] }, 'no', { error: true }),
    call('Agent', { description: 'Check links', subagent_type: 'Explore' }, 'started', { id: 'one', result: { status: 'async_launched', agentId: 'a1' } }),
    call('Agent', { description: 'Compare prices', subagent_type: 'Explore' }, 'started', { id: 'two' }),
    call('Agent', { description: 'Copied along' }, 'started', { id: 'gone', result: { status: 'async_launched', agentId: 'a5' } }),
    call('Agent', { description: 'Files are elsewhere' }, 'report', { result: { status: 'completed', agentId: 'a9' } }),
    call('Agent', { description: 'Never allowed' }, 'denied', { error: true }),
  ]));
  agent('a1', { description: 'Check links', agentType: 'Explore', toolUseId: 'one' }, false, 0);
  agent('a2', { description: 'Compare prices', agentType: 'Explore', toolUseId: 'two', finished: true }, true, 600);
  agent('a3', { description: 'Started by a subagent', parentAgentId: 'a1' }, true, 300);
  agent('a4', { description: 'Was killed' }, false, 90);
  agent('a5', null, true, 80);
  agent('a6', null, true, 80); // nothing says what it did
  assert.deepEqual(brief(await tasks()), [
    ['Read the code', 'done', 'main'], ['Fix the total', 'done', 'main'], ['Write the test', 'working', 'main'], ['Update the docs', 'waiting', 'main'],
    ['Files are elsewhere', 'done', 'Subagent'], ['Compare prices', 'done', 'a2'], ['Started by a subagent', 'done', 'a3'], ['Was killed', 'stopped', 'a4'],
    ['Copied along', 'done', 'a5'], ['Check links', 'working', 'a1'],
  ]);
  const { subagents } = (await claudeWork(new Map([[ID, true]]), root)).get(ID)!;
  assert.deepEqual(subagents.map((a) => [a.id, a.active]), [['a2', false], ['a3', false], ['a4', false], ['a1', true]]);
});

test('a task given to a named subagent is one task, and others are not joined by their words', async () => {
  const { log, agent, tasks } = claudeHome();
  writeFileSync(log, lines([
    call('TaskCreate', { subject: 'Check links' }, 'Task #1 created successfully: Check links'),
    call('TaskCreate', { subject: 'Compare prices' }, 'Task #2 created successfully: Compare prices'),
    call('TaskCreate', { subject: 'Not needed' }, 'Task #3 created successfully: Not needed'),
    call('Agent', { description: 'Look at links', name: 'linker' }, 'started', { id: 'one' }),
    call('Agent', { description: 'Compare prices' }, 'started', { id: 'two' }),
    call('TaskUpdate', { taskId: '1', status: 'in_progress', owner: 'linker' }),
    call('TaskUpdate', { taskId: '2', status: 'completed', subject: 'Compare all prices' }),
    call('TaskUpdate', { taskId: '3', status: 'deleted' }),
  ]));
  agent('a1', { description: 'Look at links', toolUseId: 'one' }, false, 0);
  agent('a2', { description: 'Compare prices', toolUseId: 'two' }, true, 1);
  assert.deepEqual(brief(await tasks()), [['Check links', 'working', 'a1'], ['Compare all prices', 'done', 'main'], ['Compare prices', 'done', 'a2']]);
});

test('only what was added to a transcript is read, once its line is complete', async () => {
  const { log, tasks } = claudeHome();
  const todo = (...todos: [string, string][]) => lines([call('TodoWrite', { todos: todos.map(([content, status]) => ({ content, status })) })]);
  const first = todo(['One', 'in_progress'], ['Two', 'pending']);
  writeFileSync(log, first);
  assert.deepEqual(brief(await tasks()), [['One', 'working', 'main'], ['Two', 'waiting', 'main']]);
  // Spoiling what was read already shows whether it is read again.
  writeSync(openSync(log, 'r+'), ' '.repeat(first.length - 1), 0);
  const next = todo(['One', 'completed'], ['Two', 'in_progress']);
  appendFileSync(log, next.slice(0, -20));
  assert.deepEqual(brief(await tasks()), [['One', 'working', 'main'], ['Two', 'waiting', 'main']]);
  appendFileSync(log, next.slice(-20));
  // Two readers at once must not take the same lines twice.
  const [a, b] = await Promise.all([tasks(), tasks(false)]);
  assert.deepEqual(brief(a), [['One', 'done', 'main'], ['Two', 'working', 'main']]);
  assert.deepEqual(brief(b), brief(a), 'an open turn written to just now is live, whatever the registry says');
  appendFileSync(log, lines([ends()]));
  assert.deepEqual(brief(await tasks(false)), [['One', 'done', 'main'], ['Two', 'stopped', 'main']]);
  writeFileSync(log, todo(['Anew', 'pending']));
  assert.deepEqual(brief(await tasks()), [['Anew', 'waiting', 'main']]);
});

test('a line longer than one read is still read whole', async () => {
  const { log, tasks } = claudeHome();
  const long = call('TodoWrite', { todos: [{ content: 'After a picture', status: 'pending' }] });
  (long[1] as Record<string, unknown>).picture = 'é'.repeat(5_000_000);
  writeFileSync(log, lines([long]));
  assert.deepEqual(brief(await tasks()), [['After a picture', 'waiting', 'main']]);
});

let clock = Date.now();
const event = (kind: string, id: string, path: string) => ({ timestamp: new Date(clock++).toISOString(), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'SubAgentActivity', kind, agent_thread_id: id, agent_path: path } } });
const codexPlan = (id: string, plan: object[], output = 'Plan updated') => [
  { type: 'response_item', payload: { type: 'function_call', name: 'update_plan', call_id: id, arguments: JSON.stringify({ plan }) } },
  { type: 'response_item', payload: { type: 'function_call_output', call_id: id, output } },
];
const thread = (id: string, more: Partial<SavedSession> = {}): SavedSession => ({ id, provider: 'codex', title: id, origin: 'Codex CLI', cwd: '', updated: Date.now(), active: true, ...more });

test('a Codex session shows its plan and the threads it started', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-tasks-')), path = join(root, 'rollout-main.jsonl');
  writeFileSync(path, lines([
    codexPlan('1', [{ step: 'Read the code', status: 'completed' }, { step: 'Fix it', status: 'in_progress' }]),
    codexPlan('2', [{ step: 'Refused', status: 'pending' }], 'invalid plan'),
    '{"type":"response_item","payload":{"type":"function_call","name":"update_plan"',
    event('started', 'c1', '/root/check_links'), event('started', 'c2', '/root/compare_prices'), event('completed', 'c1', '/root/check_links'),
    event('started', 'c3', '/root/look_again'), event('interrupted', 'c3', '/root/look_again'), event('interacted', 'parent', '/root'),
  ]));
  const session = thread('main'), listed = [thread('c1', { nickname: 'Ada', active: false }), thread('c4', { title: 'Older kind', active: false, updated: 1 })];
  assert.deepEqual(brief((await codexWork(session, listed, path, root)).tasks), [
    ['Read the code', 'done', 'main'], ['Fix it', 'working', 'main'], ['Older kind', 'done', 'c4'],
    ['Compare prices', 'working', 'c2'], ['Check links', 'done', 'c1'], ['Look again', 'stopped', 'c3'],
  ]);
  appendFileSync(path, lines([codexPlan('3', [{ step: 'Fix it', status: 'completed' }]), event('completed', 'c2', '/root/compare_prices')]));
  const { tasks, subagents } = await codexWork({ ...session, active: false }, [], path, root);
  assert.deepEqual(brief(tasks), [['Read the code', 'done', 'main'], ['Fix it', 'done', 'main'], ['Check links', 'done', 'c1'], ['Look again', 'stopped', 'c3'], ['Compare prices', 'done', 'c2']]);
  assert.deepEqual(subagents.map((a) => a.active), [false, false, false]);
  // A path outside the session logs is not read, whatever the app server says.
  assert.deepEqual((await codexWork(session, [], path, join(root, 'elsewhere'))).tasks, []);
  assert.deepEqual((await codexWork(thread('other'), [], path, root)).tasks, []);
});

const setEnv = (t: TestContext, key: string, value: string) => {
  const old = process.env[key];
  t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  process.env[key] = value;
};
const engineFor = (path: string) => ({ project: () => ({ path }), agents: () => [], ownsSession: () => false }) as unknown as Parameters<typeof sessionLibrary>[0];

test('the list of Claude sessions carries their tasks without keys, and a session without tasks as before', async (t) => {
  const path = realpathSync(tempRepo({ 'a.txt': 'a' })), home = mkdtempSync(join(tmpdir(), 'claude-home-'));
  setEnv(t, 'CLAUDE_CONFIG_DIR', home);
  const dir = join(home, 'projects', path.replace(/[^a-zA-Z0-9]/g, '-')), other = ID.replace('1', '9');
  mkdirSync(dir, { recursive: true });
  const asks = (sessionId: string) => ({ parentUuid: null, isSidechain: false, type: 'user', cwd: path, sessionId, uuid: sessionId, timestamp: new Date().toISOString(), message: { role: 'user', content: 'Fix the total' } });
  writeFileSync(join(dir, ID + '.jsonl'), lines([asks(ID), plan(['Use sk-abcdefghijklmnopqrst', 'pending'])]));
  writeFileSync(join(dir, other + '.jsonl'), lines([asks(other), ends()]));
  const found = await sessionLibrary(engineFor(path))('claude', path);
  assert.ok('sessions' in found);
  const row = (id: string) => found.sessions.find((s) => s.id === id)!;
  assert.deepEqual(row(ID).tasks, [{ title: 'Use [hidden key]', state: 'waiting' }]);
  assert.equal('tasks' in row(other), false);
});

test('Codex threads that a session started are its tasks, and are read only through it', async (t) => {
  const path = realpathSync(tempRepo({ 'a.txt': 'a' })), home = mkdtempSync(join(tmpdir(), 'codex-home-')), bin = mkdtempSync(join(tmpdir(), 'codex-bin-'));
  setEnv(t, 'CODEX_HOME', home);
  setEnv(t, 'PATH', bin + ':' + process.env.PATH);
  mkdirSync(join(home, 'sessions'));
  const rollout = (id: string, rows: unknown[]) => { const p = join(home, 'sessions', `rollout-${id}.jsonl`); writeFileSync(p, lines(rows)); return p; };
  const row = (id: string, more = {}) => ({ id, cwd: path, source: 'cli', updatedAt: Math.floor(Date.now() / 1000) - 60, name: 'Thread ' + id, ...more });
  const data = [
    row('main', { path: rollout('main', [{ type: 'event_msg', payload: { type: 'task_started' } }, event('started', 'quiet', '/root/check_links')]) }),
    row('child', { name: null, parentThreadId: 'main', agentNickname: 'Ada', source: { subAgent: { thread_spawn: { agent_path: '/root/compare_prices' } } } }),
    row('grandchild', { parentThreadId: 'child' }),
    row('orphan', { parentThreadId: 'not listed' }),
    row('other', { path: rollout('other', [event('started', 'secret', '/root/other_work')]) }),
  ];
  writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'thread/list' ? { data: ${JSON.stringify(data)} } : method === 'thread/turns/list' ? { data: [{ items: [{ type: 'agentMessage', text: 'I am ' + params.threadId }] }] } : {};
  console.log(JSON.stringify({ id, result }));
});
`);
  writeFileSync(join(bin, 'package.json'), '{"type":"module"}');
  chmodSync(join(bin, 'codex'), 0o755);
  const lookup = sessionLibrary(engineFor(path));
  const found = await lookup('codex', path);
  assert.ok('sessions' in found);
  assert.deepEqual(found.sessions.map((s) => [s.id, brief(s.tasks)]), [
    ['main', [['Compare prices', 'done', 'child'], ['Thread grandchild', 'done', 'grandchild'], ['Check links', 'working', 'quiet']]],
    ['orphan', undefined],
    ['other', [['Other work', 'stopped', 'secret']]],
  ]);
  assert.equal(found.sessions[0].tasks![0].by!.name, 'Ada');
  for (const id of ['quiet', 'child']) {
    const read = await lookup('codex', path, 'main', true, id);
    assert.ok('lines' in read);
    assert.deepEqual(read.lines, [{ kind: 'assistant', text: 'I am ' + id }]);
    assert.deepEqual(read.subagents?.map((a) => a.id), ['child', 'grandchild', 'quiet']);
  }
  await assert.rejects(lookup('codex', path, 'main', true, 'secret'), /Unknown subagent/);
  await assert.rejects(lookup('codex', path, 'main', true, 'orphan'), /Unknown subagent/);
  await assert.rejects(lookup('codex', path, 'child', true), /no longer available/);
});
