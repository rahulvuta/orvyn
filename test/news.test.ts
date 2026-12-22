import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LiveMessage } from '../src/shared/types.ts';
import { freshNews } from '../src/web/news.ts';
import { setup, until } from './service.ts';

/** Reads the live stream as a browser does, until `enough`. */
async function listen(port: number, after: number, enough: (all: LiveMessage[]) => boolean) {
  const abort = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/events?after=0`, { headers: { cookie: `orvyn_${port}=k`, 'last-event-id': String(after) }, signal: abort.signal });
  const all: LiveMessage[] = [];
  let text = '';
  for await (const chunk of res.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
    const parts = (text += chunk).split('\n\n');
    text = parts.pop()!;
    for (const p of parts) { const data = p.split('\n').find((l) => l.startsWith('data: ')); if (data) all.push(JSON.parse(data.slice(6))); }
    if (enough(all)) break;
  }
  abort.abort();
  return all;
}
const caughtUp = (all: LiveMessage[]) => all.some((m) => m.kind === 'plans'); // sent right after what was missed

test('approvals, blocked changes and landings are news once, through reloads and reconnects', async () => {
  const t = await setup({ check: 'test ! -f bad.ts' });
  const id = await t.add('claude');
  const start = (await t.engine.state()).lastEvent;
  const got: LiveMessage[] = [];
  t.engine.subscribe((m) => got.push(m));
  const news = freshNews();
  const told = () => got.map(news).filter((n) => n !== null);

  const answer = t.session(id).o.onApproval({ kind: 'command', action: 'npm run build', cwd: '/', reason: '' });
  const [asked, ...rest] = told();
  assert.deepEqual([asked.title, asked.body, asked.agentId, asked.change, rest.length], ['Claude 1 needs your approval', 'npm run build', id, undefined, 0]);
  assert.deepEqual(told(), [], 'the same events again are not news');

  const reload = (await t.engine.state()).lastEvent;
  assert.deepEqual((await listen(t.port(), reload, caughtUp)).map(freshNews()).filter(Boolean), [], 'a reload does not repeat it');
  const missed = await listen(t.port(), start, caughtUp);
  assert.deepEqual(missed.map(freshNews()).filter(Boolean), [asked], 'a reconnect brings what was missed');
  const once = freshNews();
  missed.map(once);
  assert.deepEqual(missed.map(once).filter(Boolean), [], 'and only once');

  t.engine.decide((await t.engine.state()).approvals[0].id, { allow: true });
  await answer;
  assert.deepEqual((await listen(t.port(), start, caughtUp)).map(freshNews()).filter(Boolean), [], 'an answered request is not news any more');
  assert.deepEqual(told(), [], 'nor is the answer');

  t.write(id, 'x', 'bad.ts');
  const bad = await t.engine.submitChange(id, 'Break it');
  await until('blocked', () => t.engine.change(bad.id).state === 'blocked');
  const blocked = told();
  assert.deepEqual(blocked.map((n) => [n.title, n.change, n.agentId]), [[`Change #${bad.id} is blocked`, bad.id, id]]);
  assert.match(blocked[0].body, /^Break it\n.+/);
});

test('a change is news when it can land and when it landed', async () => {
  const t = await setup({ check: 'true' });
  const id = await t.add('claude');
  const got: LiveMessage[] = [];
  t.engine.subscribe((m) => got.push(m));
  t.write(id, 'x');
  const c = await t.engine.submitChange(id, 'Fix it');
  await until('awaiting', () => t.engine.change(c.id).state === 'awaiting');
  await t.queue.land(c.id);
  const titles = (all: LiveMessage[]) => all.map(freshNews()).flatMap((n) => n?.title ?? []);
  const expected = [`Change #${c.id} needs your approval to land`, `Change #${c.id} landed`];
  assert.deepEqual(titles(got), expected);
  assert.deepEqual(titles(got.toReversed()), expected.toReversed(), 'an event that arrives after a later one still counts');
});

test('an agent that Orvyn paused is news, one that you paused is not', async () => {
  const t = await setup();
  const [mine, looping] = [await t.add('claude'), await t.add('codex')];
  const got: LiveMessage[] = [];
  t.engine.subscribe((m) => got.push(m));
  await t.engine.interrupt(mine);
  for (let i = 0; i < 200; i++) t.session(looping).o.onEvent({ type: 'tool', id: `${i}`, summary: 'Edit a.ts', state: 'started' });
  const news = freshNews();
  assert.deepEqual(got.map(news).filter(Boolean).map((n) => [n!.title, n!.body]), [['Codex 1 is paused', 'Interrupted after 200 steps in one turn. Send a message to continue.']]);
});
