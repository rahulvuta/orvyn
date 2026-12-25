import assert from 'node:assert/strict';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { amount, spent } from '../src/shared/budget.ts';
import { openDb } from '../src/server/db.ts';
import type { AgentEvent } from '../src/server/adapters/adapter.ts';
import { claude } from '../src/server/adapters/claude.ts';
import { codex } from '../src/server/adapters/codex.ts';
import { settle, setup, until } from './service.ts';

const task = (id: string, dependsOn: string[] = []) => ({ id, title: `Do ${id}`, instructions: `Work on ${id}`, role: 'Worker', provider: 'claude' as const, dependsOn, files: [], acceptance: ['it works'], tests: '' });

async function service(reviews = false) {
  const t = await setup({ check: 'true', reviews });
  const use = (id: string, type: 'usage' | 'spending', input: number, cached = 0, output = 0) => t.session(id).o.onEvent({ type, usage: { input, cached, output } });
  const shows = (id: string) => { const { status, activity } = t.engine.agent(id); return [status, activity]; };
  const plans = t.team.routes.at(-1)!;
  const post = (path: string, body: object = {}) => plans('POST', ['plans', ...path.split('/').filter(Boolean)], body);
  const now = () => t.engine.plans()[0];
  const started = async (id: string) => { const of = () => now().tasks.find((x) => x.id === id)!.agentId!; await until(`an agent for ${id}`, of); await t.heard(of(), 1); return of(); };
  return { ...t, use, shows, plans, post, now, started };
}

test('an amount is read as people write it, and cached input is not counted', () => {
  assert.deepEqual(['200000', '200,000', '200k', ' 1.5M ', '0', '', 'lots', '-5', '1e9'].map(amount), [200_000, 200_000, 200_000, 1_500_000, undefined, undefined, undefined, undefined, undefined]);
  assert.deepEqual([spent({ input: 100, cached: 90, output: 5 }), spent(null)], [15, 0]);
});

test('without a budget nothing stops, however much is used', async () => {
  const t = await service();
  const id = await t.add('claude');
  assert.equal(t.engine.agent(id).budget, null);
  t.use(id, 'spending', 1e9);
  t.use(id, 'usage', 1e9);
  t.engine.message(id, 'more');
  t.finish(id);
  await t.heard(id, 2);
  assert.deepEqual([t.session(id).interrupts, t.engine.agent(id).status], [0, 'running']);
});

test('a used up budget interrupts the turn, and only more tokens let anything start again', async () => {
  const t = await service();
  const [id, other] = [await t.add('claude'), await t.add('codex')];
  t.engine.setBudget(id, 1000);
  assert.throws(() => t.engine.setBudget('nobody', 5), /does not exist/);
  t.use(id, 'spending', 50_000, 49_500, 499);
  assert.equal(t.engine.agent(id).status, 'running', '999 count');
  t.engine.message(id, 'written before it stopped');
  t.use(id, 'spending', 50_000, 49_500, 500);
  const held = ['waiting', 'Reached its budget of 1,000 tokens. Add more to let it go on.'];
  assert.deepEqual(t.engine.agent(id).usage, { input: 50_000, cached: 49_500, output: 500 }, 'counted even if the provider says nothing more');
  assert.deepEqual([t.session(id).interrupts, ...t.shows(id)], [1, ...held]);
  const events = t.engine.history(id).length;
  assert.throws(() => t.engine.message(id, 'go on'), /^Error: Not sent\. Reached its budget of 1,000 tokens/);
  assert.equal(t.engine.history(id).length, events, 'a refused message is not kept');
  t.engine.tell(id, 'Code you use has landed');
  t.engine.relay(other, id, 'hello', 'note');
  await settle();
  assert.deepEqual([t.sent(id).length, ...t.shows(id)], [1, ...held]);
  t.engine.setBudget(id, 900);
  assert.equal(t.engine.agent(id).status, 'waiting', 'still less than it used');
  t.engine.setBudget(id, 2000);
  await t.heard(id, 2);
  for (const part of [/written before it stopped/, /Code you use has landed/, /hello/, /The user gave you more\. Go on/]) assert.match(t.sent(id)[1], part);
});

test('usage that comes only with the end of a turn stops the next one, also after a restart', async () => {
  const t = await service();
  const id = await t.add('claude', 'architect');
  t.engine.setBudget(id, 10);
  t.use(id, 'usage', 500);
  t.finish(id);
  assert.equal(t.engine.agent(id).status, 'completed', 'finished work is not held back');
  t.engine.tell(id, 'One more thing');
  assert.equal(t.engine.agent(id).status, 'waiting');
  const again = t.start();
  assert.deepEqual([again.engine.agent(id).status, again.engine.agent(id).budget], ['waiting', 10]);
  await settle();
  assert.equal(t.sent(id).length, 1, 'nothing resumed');
  again.engine.setBudget(id, null);
  await t.heard(id, 2);
  assert.match(t.sent(id)[1], /One more thing/);
});

test('pausing it yourself stays a pause when you raise its budget', async () => {
  const t = await service();
  const id = await t.add('claude');
  t.engine.setBudget(id, 10);
  await t.engine.interrupt(id);
  t.use(id, 'usage', 20);
  t.engine.setBudget(id, 100);
  await settle();
  assert.deepEqual([t.sent(id).length, ...t.shows(id)], [1, 'waiting', 'Interrupted. Send a message to continue.']);
});

test('a plan pauses with everyone in it when they used its budget together', async () => {
  const t = await service();
  const { id: n } = await t.post('', { goal: 'Better', risks: [], tasks: [task('a'), task('b'), task('c', ['a'])], budget: 100 }) as { id: number };
  await t.post(`${n}/approve`, t.now());
  assert.equal(t.now().budget, 100, 'approving keeps it');
  const [a, b] = [await t.started('a'), await t.started('b')];
  t.use(a, 'spending', 60);
  assert.equal(t.now().state, 'running');
  t.use(b, 'spending', 40);
  await until('the plan to pause', () => t.now().state === 'paused');
  assert.equal(t.now().held, 'Reached its budget of 100 tokens');
  for (const id of [a, b]) assert.deepEqual([t.session(id).interrupts, ...t.shows(id)], [1, 'waiting', "Reached the plan's budget of 100 tokens. Add more to the plan to let it go on."]);
  assert.deepEqual(await t.plans('GET', ['plans', String(n), 'used'], {}), { used: 100 });
  await assert.rejects(t.post(`${n}/continue`), /Reached its budget of 100 tokens\. Add more tokens first/);
  t.engine.tell(b, 'Something landed');
  await assert.rejects(async () => t.engine.message(a, 'go on'), /Not sent\. Reached the plan's budget/);
  await settle();
  assert.deepEqual([t.sent(a).length, t.sent(b).length], [1, 1]);
  await assert.rejects(t.post(`${n}/budget`, { budget: -1 }), /whole number/);
  await t.post(`${n}/budget`, { budget: 200 });
  await t.heard(a, 2); await t.heard(b, 2);
  assert.deepEqual([t.now().state, t.now().held, t.now().tasks.map((x) => x.state)], ['running', undefined, ['running', 'running', 'planned']]);
});

test('a plan\'s budget also holds its reviewers and the teams below it', async () => {
  const t = await service(true);
  const { id: n } = await t.post('', { goal: 'Better', risks: [], tasks: [task('a'), { ...task('lead'), role: 'Feature Lead' }], budget: 100 }) as { id: number };
  await t.post(`${n}/approve`, t.now());
  const [a, lead] = [await t.started('a'), await t.started('lead')];
  assert.ok((await t.call(lead, 'propose_plan', { goal: 'Part', risks: [], tasks: [task('x')] })).ok);
  t.finish(lead);
  await t.status(lead, 'waiting');
  const below = () => t.engine.plans()[1];
  await t.post(`${below().id}/approve`, below());
  await until('the agent below', () => below().tasks[0].agentId);
  const x = below().tasks[0].agentId!;
  await t.heard(x, 1);
  t.write(a, 'new\n');
  assert.ok((await t.call(a, 'submit_change', { summary: 'Add it' })).ok);
  t.use(x, 'spending', 100);
  await until('both to pause', () => t.now().state === 'paused' && below().state === 'paused');
  await until('the reviewer', () => t.engine.agents().find((r) => r.role === 'Reviewer')?.status === 'waiting');
  const reviewer = t.engine.agents().find((r) => r.role === 'Reviewer')!.id;
  assert.equal(t.sent(reviewer).length, 0, 'it never started');
  await assert.rejects(t.post(`${below().id}/continue`), /Reached the plan's budget/);
  await t.post(`${n}/budget`, { budget: null });
  await t.heard(reviewer, 1); await t.heard(x, 2);
  assert.deepEqual([t.now().state, below().state], ['running', 'running']);
});

test('a plan that used up its budget with its last task is done', async () => {
  const t = await service();
  const { id: n } = await t.post('', { goal: 'Look', risks: [], tasks: [{ ...task('a'), role: 'Architect' }], budget: 10 }) as { id: number };
  await t.post(`${n}/approve`, t.now());
  const a = await t.started('a');
  t.use(a, 'usage', 50);
  t.finish(a);
  await until('the plan to end', () => t.now().state === 'done');
});

test('both providers say during a turn what it used so far', async () => {
  const path = process.env.PATH;
  process.env.PATH = `${join(import.meta.dirname, 'bin')}${delimiter}${path}`;
  try {
    for (const adapter of [claude, codex]) {
      const events: AgentEvent[] = [];
      const s = await adapter.open({ cwd: tmpdir(), model: 'm', instructions: '', access: 'read', onEvent: (e) => events.push(e), onApproval: async () => ({ allow: false }) });
      await s.send('spend');
      await until('the end of the turn', () => events.some((e) => e.type === 'turn_ended'));
      s.close();
      assert.deepEqual(events.filter((e) => e.type === 'spending').map((e) => e.usage).slice(0, 2), [{ input: 110, cached: 100, output: 5 }, { input: 230, cached: 200, output: 12 }], adapter.provider);
    }
  } finally { process.env.PATH = path; }
});

test('a database from before budgets has none', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'orvyn-old-')), 'orvyn.db');
  const old = openDb(file);
  old.exec("ALTER TABLE agents DROP COLUMN budget; INSERT INTO projects (path, setup_command, opened_at) VALUES ('/x', '', 1); INSERT INTO agents (id, project, name, provider, model, task, status, activity, branch, base, x, y) VALUES ('a', '/x', 'Claude 1', 'claude', 'm', 't', 'completed', '', 'b', 'c', 0, 0)");
  old.close();
  openDb(file).close();
  assert.equal((new DatabaseSync(file).prepare('SELECT budget FROM agents').get() as { budget: null }).budget, null);
});

test('Codex counts as busy while a command it started outlives its turn', async () => {
  const path = process.env.PATH;
  process.env.PATH = `${join(import.meta.dirname, 'bin')}${delimiter}${path}`;
  try {
    let ended = () => {};
    const s = await codex.open({ cwd: tmpdir(), model: 'm', instructions: '', access: 'read', onEvent: (e) => { if (e.type === 'turn_ended') ended(); }, onApproval: async () => ({ allow: false }) });
    const busy = [s.busy!()];
    for (const text of ['serve', 'stop']) { await new Promise<void>((ok) => { ended = ok; void s.send(text); }); busy.push(s.busy!()); }
    s.close();
    assert.deepEqual(busy, [false, true, false]);
  } finally { process.env.PATH = path; }
});
