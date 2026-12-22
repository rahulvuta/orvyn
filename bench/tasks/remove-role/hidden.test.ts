import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Role } from '../src/shared/types.ts';
import { setup } from './service.ts';

type T = Awaited<ReturnType<typeof setup>>;
const post = async (t: T, path: string, body: object = {}) =>
  (await fetch(`http://127.0.0.1:${t.port()}/api/${path}`, { method: 'POST', headers: { cookie: `orvyn_${t.port()}=k`, origin: `http://127.0.0.1:${t.port()}` }, body: JSON.stringify(body) })).status;
const listed = async (t: T) => ((await (await fetch(`http://127.0.0.1:${t.port()}/api/roles`, { headers: { cookie: `orvyn_${t.port()}=k` } })).json()) as { roles: Role[] }).roles;
const mine = { name: 'Painter', instructions: 'Paint the shed.', provider: null, model: '', access: 'write', tools: ['submit_review'] };

test('a role of yours is gone for new agents, also after a restart, and its name is free', async () => {
  const t = await setup();
  const { id } = t.team.roles.save(mine);
  t.team.roles.save({ ...mine, instructions: 'Paint it red.' }, id);
  const before = (await listed(t)).length;
  assert.equal(await post(t, `roles/${id}/remove`), 200);
  const now = await listed(t);
  assert.deepEqual([now.length, now.some((r) => r.id === id || r.name === 'Painter')], [before - 1, false]);
  await assert.rejects(t.add('claude', id));
  assert.equal(await post(t, `roles/${id}/remove`), 400, 'it is already gone');
  assert.equal(await post(t, `roles/${id}`, mine), 400, 'a removed role cannot be edited back');
  assert.equal(t.start().team.roles.list().some((r) => r.id === id), false, 'it came back after a restart');
  assert.equal(await post(t, 'roles', mine), 200, 'the name is free');
});

test('built-in roles, unknown roles and the reviewing role stay', async () => {
  const t = await setup();
  const before = await listed(t);
  for (const id of ['worker', 'reviewer', 'architect', 'nothing']) assert.equal(await post(t, `roles/${id}/remove`), 400, id);
  assert.deepEqual(await listed(t), before);
  const { id } = t.team.roles.save(mine);
  assert.equal(await post(t, 'reviewer', { role: id }), 200);
  assert.equal(await post(t, `roles/${id}/remove`), 400, 'it reviews');
  assert.equal((await listed(t)).some((r) => r.id === id), true);
  assert.equal(await post(t, 'reviewer', { role: null }), 200);
  assert.equal(await post(t, `roles/${id}/remove`), 200);
});

test('an agent that has the role goes on, also in a new session', async () => {
  const t = await setup();
  const { id } = t.team.roles.save({ ...mine, tools: ['send_message'] });
  const agent = await t.add('claude', id);
  assert.equal(await post(t, `roles/${id}/remove`), 200);
  t.session(agent).o.onEvent({ type: 'closed', reason: 'gone' });
  t.engine.message(agent, 'go on');
  await t.heard(agent, 2);
  assert.match(t.session(agent).o.instructions, /Paint the shed/);
  assert.equal(t.engine.agent(agent).role, 'Painter');
  assert.match((await t.call(agent, 'send_message', { to: 'x', body: 'y' })).text, /no other agent/);
});
