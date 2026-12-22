import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { choose, difficulty } from '../src/server/auto.ts';
import { openDb } from '../src/server/db.ts';
import type { Limit, Limits, ModelRule, Provider, ProviderInfo } from '../src/shared/types.ts';
import { setup, until } from './service.ts';

const info = (provider: Provider, ids: string[], problem: string | null = null): ProviderInfo => ({ provider, version: '1', models: ids.map((id) => ({ id, label: id.toUpperCase() })), problem });
const claude = info('claude', ['default', 'haiku', 'opus']), codex = info('codex', ['gpt-6.1-terra', 'gpt-6-astra', 'gpt-6-luna']);
const used = (...limits: [string, number | null][]): Limits => ({ source: 'x', at: 1, limits: limits.map(([name, used]): Limit => ({ name, used, resetsAt: null })), problem: null });
const pick = (task: string, o: { rules?: ModelRule[]; providers?: ProviderInfo[]; limits?: Partial<Record<Provider, Limits>>; about?: string } = {}) => {
  const { provider, model, reason } = choose({ task, about: o.about, rules: o.rules ?? [], providers: o.providers ?? [claude, codex], limits: o.limits ?? {} });
  return [provider, model, reason];
};
const rule = (words: string, provider: Provider = 'claude', model = 'haiku'): ModelRule => ({ words, provider, model });

test('difficulty is a guess from words, files, length and role', () => {
  const size = (task: string, role?: string) => difficulty({ task, role: role ? { id: role, name: role } : undefined }).size;
  assert.equal(size('Fix a typo in the header'), 'small');
  assert.equal(size('Migrate the store to SQLite'), 'large');
  assert.equal(size('Show the total in the cart'), 'default');
  assert.equal(size('Fix the docs of the migration'), 'default', 'mixed signs');
  assert.equal(size('Change a1.ts b1.ts c1.ts d1.ts'), 'large');
  assert.equal(size('Show the total', 'architect'), 'large');
  assert.equal(size(`Fix a typo ${'and more '.repeat(40)}`), 'default', 'too long to be easy');
  assert.equal(size('word '.repeat(251)), 'large');
  assert.equal(size('Trace the embraced designer'), 'default', 'parts of words do not count');
});

test('a rule beats difficulty and limits, matches whole words, and the first match wins', () => {
  const limits = { claude: used(['5 hours', 99]), codex: used(['5 hours', 0]) };
  const rules = [rule('test, unit tests'), rule('migrate', 'codex', 'gpt-6-luna')];
  assert.deepEqual(pick('Migrate the Test helpers', { rules, limits }), ['claude', 'haiku', 'Your rule for “test” says Claude Code, HAIKU.']);
  assert.deepEqual(pick('Migrate the latest contest', { rules, limits }).slice(0, 2), ['codex', 'gpt-6-luna']);
  assert.equal(pick('Write unit  tests', { rules })[1], 'haiku');
  assert.equal(pick('Show the total\n\nRun every test', { rules, about: 'Show the total' })[1], 'default', 'only the title of a plan task counts');
  assert.equal(pick('Use C++ here', { rules: [rule('c++')] })[1], 'haiku', 'signs are taken as they are');
});

test('a rule that cannot be followed is skipped and says so', () => {
  assert.deepEqual(pick('Write a test', { rules: [rule('test', 'claude', 'gone'), rule('test', 'codex', 'gpt-6-luna')] }),
    ['codex', 'gpt-6-luna', 'Skipped your rule for “test”: Claude Code does not offer gone now. Your rule for “test” says Codex, GPT-6-LUNA.']);
  assert.deepEqual(pick('Write a test', { rules: [rule('test', 'codex', 'gpt-6-luna')], providers: [claude, info('codex', [], 'Signed out.')] }),
    ['claude', 'default', 'Skipped your rule for “test”: Codex is not ready. Looks neither easy nor hard, so Claude Code’s default model. Codex is not ready: Signed out.']);
  assert.match(pick('Write a test', { rules: [rule('test', 'codex', 'gpt-6-luna')], providers: [claude] })[2], /it names Codex, but this has to be Claude Code/);
});

test('difficulty sizes the model, then the provider with more left gets it', () => {
  const limits = { claude: used(['5 hours', 34], ['7 days', 7]), codex: used(['5 hours', 0], ['7 days', 96]) };
  assert.deepEqual(pick('Fix a typo', { limits }), ['claude', 'haiku', 'Looks easy (“typo”), so Claude Code’s HAIKU. Plan left: Claude Code 66%, Codex 4%.']);
  assert.deepEqual(pick('Refactor it', { limits: { claude: used(['5 hours', 60]), codex: used(['5 hours', 10]) } }).slice(0, 2), ['codex', 'gpt-6-astra']);
  // A limit of one model only counts when that model would run.
  const opus = { claude: used(['5 hours', 10], ['7 days, Opus', 95]), codex: used(['codex, 5 hours', 50]) };
  assert.equal(pick('Refactor it', { limits: opus })[0], 'codex');
  assert.equal(pick('Fix a typo', { limits: opus })[0], 'claude');
});

test('missing limits still give a choice that says what is not known', () => {
  assert.deepEqual(pick('Show the total'), ['claude', 'default', 'Looks neither easy nor hard, so Claude Code’s default model. Neither provider said how much of its plan is left.']);
  assert.deepEqual(pick('Show the total', { limits: { claude: used(['5 hours', null]), codex: used(['5 hours', 12]) } }),
    ['codex', 'gpt-6.1-terra', 'Looks neither easy nor hard, so Codex’s default model. Plan left: Claude Code did not say, Codex 88%.']);
  assert.equal(pick('Show the total', { limits: { codex: used(['5 hours', 95]) } })[0], 'claude', 'almost used up loses to not known');
});

test('unknown models fall back to the default, and nobody ready is an error', () => {
  assert.deepEqual(pick('Refactor it', { providers: [info('codex', ['new-a', 'new-b'])] }), ['codex', 'new-a', 'Looks hard (“refactor”), so Codex’s default model (it lists no large one Orvyn knows).']);
  assert.deepEqual(pick('Refactor it', { providers: [info('claude', ['haiku'])] }), ['claude', 'haiku', 'Looks hard (“refactor”), Claude Code offers only HAIKU.']);
  assert.throws(() => pick('x', { providers: [info('claude', [], 'Out.'), info('codex', [], 'Gone.')] }), /Claude Code is not ready: Out\. Codex is not ready: Gone\./);
});

async function service() {
  const t = await setup({ check: 'true', reviews: true });
  t.fakes.claude.adapter.check = async () => claude;
  t.fakes.codex.adapter.check = async () => codex;
  const api = async (method: string, path: string, body?: object) => {
    const origin = `http://127.0.0.1:${t.port()}`;
    return (await fetch(`${origin}/api/${path}`, { method, headers: { cookie: `orvyn_${t.port()}=k`, origin }, body: body && JSON.stringify(body) })).json() as Promise<any>;
  };
  const start = async (body: object) => { const r = await api('POST', 'agents', body); assert.ok(r.id, r.error); return t.engine.agent(r.id); };
  const role = (id: string, change: object) => t.team.roles.save({ ...t.team.roles.current(id), ...change }, id);
  return { ...t, api, start, role };
}

test('a model you picked is kept, and Auto stores a real one with its reason', async () => {
  const t = await service();
  const rules = [rule('typo', 'codex', 'gpt-6-luna')];
  assert.deepEqual(await t.api('POST', 'model-rules', { rules }), { rules });
  assert.deepEqual(await t.api('GET', 'model-rules'), { rules });
  assert.match((await t.api('POST', 'model-rules', { rules: [rule(' , ')] })).error, /which words/);

  const mine = await t.start({ provider: 'claude', model: 'opus', task: 'Fix a typo' });
  assert.deepEqual([mine.provider, mine.model, mine.chosen], ['claude', 'opus', '']);
  const any = await t.start({ provider: 'auto', task: 'Fix a typo' });
  assert.deepEqual([any.provider, any.model, any.chosen], ['codex', 'gpt-6-luna', 'Your rule for “typo” says Codex, GPT-6-LUNA.']);
  assert.ok(t.engine.history(any.id).some((e) => e.type === 'status' && e.data.detail === `Auto: ${any.chosen}`));
  await t.heard(any.id, 1);
  assert.equal(t.session(any.id).o.model, 'gpt-6-luna');
  const within = await t.start({ provider: 'claude', model: 'auto', task: 'Fix a typo' });
  assert.deepEqual([within.provider, within.model], ['claude', 'haiku'], 'the provider you picked is kept');
});

test('slow and failing limits do not hold Auto up', async () => {
  const t = await service();
  t.fakes.claude.adapter.limits = () => new Promise(() => {});
  t.fakes.codex.adapter.limits = async () => { throw new Error('no'); };
  const before = Date.now();
  const a = await t.start({ provider: 'auto', task: 'Show the total' });
  assert.ok(Date.now() - before < 4000);
  assert.deepEqual([a.provider, a.model], ['claude', 'default']);
  assert.match(a.chosen, /Neither provider said/);
});

test('an Auto role works for plan tasks and reviews, and other roles stay as they were', async () => {
  const t = await service();
  const plans = t.team.routes.at(-1)!;
  const task = (id: string, provider: Provider | null, role = 'Worker') => ({ id, title: `Fix the typo ${id}`, instructions: 'x', role, provider, dependsOn: [], files: [], acceptance: ['ok'], tests: '' });
  const run = async (n: number, ...tasks: object[]) => {
    const plan = { goal: 'g', risks: [], tasks };
    await plans('POST', ['plans'], plan);
    await plans('POST', ['plans', String(n), 'approve'], plan);
    const now = () => t.engine.plans().find((p) => p.id === n)!.tasks;
    await until('agents', () => now().every((x) => x.agentId));
    return now().map((x) => t.engine.agent(x.agentId!)).map((a) => [a.provider, a.model, !!a.chosen]);
  };
  assert.deepEqual(await run(1, task('a', null), task('b', null)), [['claude', 'default', false], ['codex', 'gpt-6.1-terra', false]]);
  t.role('worker', { model: 'auto' });
  assert.equal(t.team.roles.current('worker').model, 'auto');
  t.role('reviewer', { model: 'auto' });
  // The fake Codex has 88% left, Claude gives no limits. A provider set in the task is kept.
  assert.deepEqual(await run(2, task('a', null), task('b', 'claude')), [['codex', 'gpt-6-luna', true], ['claude', 'haiku', true]]);

  const author = t.engine.plans().find((p) => p.id === 2)!.tasks[1].agentId!;
  await t.heard(author, 1);
  t.write(author, 'new\n');
  assert.ok((await t.call(author, 'submit_change', { summary: 'Fix the typo' })).ok);
  const reviewer = t.engine.agent(await t.reviewerOf());
  assert.deepEqual([reviewer.provider, reviewer.model], ['codex', 'gpt-6-luna'], 'a review still comes from the other provider');
});

test('agents of an older database have no reason', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'orvyn-old-')), 'orvyn.db');
  openDb(file).close();
  const old = new DatabaseSync(file);
  old.exec('ALTER TABLE agents DROP COLUMN chosen');
  old.exec("INSERT INTO projects (path, setup_command, opened_at) VALUES ('/p', '', 1)");
  old.exec("INSERT INTO agents (id, project, name, provider, model, task, status, activity, branch, base, x, y) VALUES ('a', '/p', 'n', 'claude', 'm', 't', 'completed', '', 'b', 'c', 0, 0)");
  old.close();
  assert.equal((openDb(file).prepare('SELECT chosen FROM agents').get() as { chosen: string }).chosen, '');
});
