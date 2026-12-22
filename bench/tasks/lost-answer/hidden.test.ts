import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settle, setup } from './service.ts';

test('an answer starts the next turn of the agent that asked, every time', async () => {
  const t = await setup();
  const [a, b] = [await t.add('claude', 'architect'), await t.add('codex', 'architect')];
  for (const round of [1, 2]) {
    await t.call(a, 'send_message', { to: 'Codex 1', body: `question ${round}`, kind: 'request' });
    t.finish(a);
    await t.status(a, 'waiting');
    t.finish(b);
    await t.heard(b, round + 1);
    const n = Number(/reply_to (\d+)/.exec(t.sent(b)[round])![1]);
    assert.equal((await t.call(b, 'send_message', { to: 'Claude 1', body: `answer ${round}`, kind: 'response', reply_to: n })).ok, true);
    await t.heard(a, round + 1);
    assert.match(t.sent(a)[round], new RegExp(`answer ${round}`));
  }
});

test('a paused agent stays paused, also if it was waiting for an answer before', async () => {
  const t = await setup();
  const [a, b] = [await t.add('claude', 'architect'), await t.add('codex', 'architect')];
  await t.engine.interrupt(a);
  await t.call(b, 'send_message', { to: 'Claude 1', body: 'hello', kind: 'request' });
  await settle();
  assert.deepEqual([t.engine.agent(a).status, t.sent(a).length], ['waiting', 1]);
});
