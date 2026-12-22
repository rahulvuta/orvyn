import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveMessage } from '../src/shared/types.ts';
import { setup } from './service.ts';

const rename = async (port: number, id: string, body: object) =>
  (await fetch(`http://127.0.0.1:${port}/api/agents/${id}/name`, { method: 'POST', headers: { cookie: `orvyn_${port}=k`, origin: `http://127.0.0.1:${port}` }, body: JSON.stringify(body) })).status;

test('a name is trimmed, saved and announced', async () => {
  const t = await setup();
  const id = await t.add('claude');
  const live: LiveMessage[] = [];
  t.engine.subscribe((m) => live.push(m));
  assert.equal(await rename(t.port(), id, { name: '  Ada ' }), 200);
  assert.equal(t.engine.agent(id).name, 'Ada');
  assert.match(JSON.stringify(live), /"Ada"/, 'open browsers were not told');
  assert.equal(await rename(t.port(), id, { name: 'ADA' }), 200, 'its own name with other capitals');
  assert.equal(t.engine.agent(id).name, 'ADA');
});

test('bad and taken names are refused and change nothing', async () => {
  const t = await setup();
  const id = await t.add('claude');
  await t.add('codex');
  for (const name of ['', '   ', 'x'.repeat(41), 'codex 1', ' CODEX 1 ', 7, null]) assert.equal(await rename(t.port(), id, { name }), 400, `${name}`);
  assert.equal(await rename(t.port(), 'nobody', { name: 'Ada' }), 400);
  assert.equal(t.engine.agent(id).name, 'Claude 1');
  assert.equal(await rename(t.port(), id, { name: 'x'.repeat(40) }), 200);
});

test('an agent added later does not get a name that is taken', async () => {
  const t = await setup();
  const first = await t.add('claude');
  assert.equal(await rename(t.port(), first, { name: 'claude 2' }), 200);
  const added = [await t.add('claude'), await t.add('claude')];
  const names = [first, ...added].map((id) => t.engine.agent(id).name.toLowerCase());
  assert.equal(new Set(names).size, 3, names.join(', '));
});

test('messages use the new name in both directions', async () => {
  const t = await setup();
  const [a, b] = [await t.add('claude', 'architect'), await t.add('codex', 'architect')];
  assert.equal(await rename(t.port(), a, { name: 'Ada' }), 200);
  assert.equal((await t.call(b, 'send_message', { to: 'Claude 1', body: 'old name' })).ok, false);
  assert.equal((await t.call(b, 'send_message', { to: 'ada', body: 'new name' })).ok, true);
  t.finish(a);
  await t.heard(a, 2);
  await t.call(a, 'send_message', { to: 'Codex 1', body: 'hello' });
  t.finish(b);
  await t.heard(b, 2);
  assert.match(t.sent(b)[1], /from Ada/);
});
