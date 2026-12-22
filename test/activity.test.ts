import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActivityPage } from '../src/shared/types.ts';
import { activityRoutes } from '../src/server/activity.ts';
import { tempRepo } from '../spikes/shared.ts';
import { setup, until } from './service.ts';

async function service() {
  const t = await setup();
  const route = activityRoutes(t);
  const log = async (filter: object = {}) => await route('POST', ['activity'], filter) as ActivityPage;
  const ask = (id: string, action: string) => t.session(id).o.onApproval({ kind: 'command', action, cwd: '/x', reason: '' });
  const open = async () => (await t.engine.state()).approvals[0];
  return { ...t, log, ask, open };
}

test('a past approval is found once, with its result', async () => {
  const t = await service();
  const id = await t.add('claude');
  for (const [action, allow] of [['npm run Build', true], ['rm -rf dist', false]] as const) {
    const answer = t.ask(id, action);
    await until('the request', t.open);
    const waiting = (await t.log({ type: 'approval', search: action })).events;
    assert.deepEqual(waiting.map((e) => e.data.state), ['pending']);
    t.engine.decide((await t.open()).id, { allow });
    await answer;
  }
  void t.ask(id, 'curl example.test');
  await until('the request', t.open);
  t.engine.stop(id);
  const found = (await t.log({ type: 'approval' })).events;
  assert.deepEqual(found.map((e) => [e.data.action, e.data.state]), [['curl example.test', 'expired'], ['rm -rf dist', 'declined'], ['npm run Build', 'allowed']]);
  assert.deepEqual((await t.log({ search: 'NPM run b' })).events.map((e) => e.data.state), ['allowed']);
  assert.deepEqual((await t.log({ type: 'approval', search: 'declined' })).events.map((e) => e.data.action), ['rm -rf dist']);
});

test('filters narrow by agent and by type, and search treats % and quotes as plain text', async () => {
  const t = await service();
  const a = await t.add('claude'), b = await t.add('codex');
  t.session(a).o.onEvent({ type: 'text', text: 'Now 100% "done"' });
  t.session(b).o.onEvent({ type: 'text', text: 'Now 100 done' });
  assert.deepEqual((await t.log({ type: 'text' })).events.map((e) => e.agentId), [b, a]);
  assert.deepEqual((await t.log({ type: 'text', agent: a })).events.map((e) => e.agentId), [a]);
  assert.deepEqual((await t.log({ search: '100% "done' })).events.map((e) => e.agentId), [a]);
  assert.deepEqual((await t.log({ search: '%' })).events.map((e) => e.agentId), [a]);
  assert.deepEqual((await t.log({ type: 'message' })).events.map((e) => e.type), ['user', 'user']);
  await assert.rejects(t.log({ type: 'toString' }), /from the list/);
  await assert.rejects(t.log({ before: '1 OR 1' }), /whole number/);
});

test('an agent given a second task has each part of its work under the right one', async () => {
  const t = await service();
  const id = await t.add('claude'), other = await t.add('codex');
  t.session(id).o.onEvent({ type: 'text', text: 'first work' });
  t.finish(id);
  t.engine.assign(id, 'the second task', 'go', t.engine.agent(id).base);
  await t.heard(id, 2);
  t.session(id).o.onEvent({ type: 'text', text: 'second work' });
  t.session(other).o.onEvent({ type: 'text', text: 'other work' });
  const { tasks } = await t.log();
  assert.deepEqual(tasks.map((x) => [x.agentId, x.title]), [[id, 'the second task'], [other, 'do it'], [id, 'do it']]);
  const said = async (task: number) => (await t.log({ task, type: 'text' })).events.map((e) => e.data.text);
  assert.deepEqual(await said(tasks[0].id), ['second work']);
  assert.deepEqual(await said(tasks[1].id), ['other work']);
  assert.deepEqual(await said(tasks[2].id), ['first work']);
});

test('pages follow each other without gaps, a finished tool is one row, and other projects stay out', async () => {
  const t = await service();
  const id = await t.add('claude');
  for (let i = 0; i < 60; i++) {
    t.session(id).o.onEvent({ type: 'tool', id: `t${i}`, summary: `step ${i}`, state: 'started' });
    t.session(id).o.onEvent({ type: 'tool', id: `t${i}`, summary: `step ${i}`, state: 'ok', output: 'long' });
  }
  t.session(id).o.onEvent({ type: 'tool', id: 'open', summary: 'step 60', state: 'started' });
  const first = await t.log({ type: 'tool' });
  assert.equal(first.events.length, 50);
  assert.equal(first.more, true);
  const second = await t.log({ type: 'tool', before: first.events.at(-1)!.id });
  assert.equal(second.more, false);
  assert.deepEqual([...first.events, ...second.events].map((e) => e.data.summary), Array.from({ length: 61 }, (_, i) => `step ${60 - i}`));
  assert.equal(first.events[1].data.output, undefined);
  t.engine.stop(id);
  await t.engine.openProject(tempRepo({ 'b.ts': 'b' }), '');
  assert.deepEqual(await t.log(), { events: [], more: false, tasks: [] });
});
