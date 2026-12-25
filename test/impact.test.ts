import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { isContract } from '../src/shared/impact.ts';
import { predict } from '../src/server/impact.ts';
import { solve } from '../bench/pairs.ts';
import { git, tempRepo } from '../spikes/shared.ts';
import { contextRoutes } from '../src/server/context.ts';
import { newShop, settle, setup as service, until } from './service.ts';

type Files = Record<string, string | null>;
const commit = (repo: string, files: Files) => {
  for (const [name, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(repo, name)); continue; }
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), body);
  }
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'change', '--allow-empty');
  return git(repo, 'rev-parse', 'HEAD').trim();
};

const code: Files = {
  'src/money.ts': `const FEE = 5;
/** In dollars. */
export function total(xs: number[]): number { return xs.length; }
export function fee(): number { return FEE; }
export function unused(a: string): string { return a; }
export type Price = { amount: number };
export function bill(): number { return fee() * 2; }
export class Till {
  open() { return 1; }
  close() { return 2; }
}
`,
  'src/order.ts': "import { total, type Price } from './money.ts';\nexport function order(): number { return total([1]); }\nexport function label(p: Price): string { return String(p.amount); }\n",
  'src/page.ts': "import { order } from './order.ts';\nexport function page(): string { return `${order()}`; }\n",
  'src/app.ts': "import { page } from './page.ts';\nexport function app(): string { return page(); }\n",
  'src/far.ts': "import { app } from './app.ts';\nexport function far(): string { return app(); }\n",
  'src/till.ts': "import { Till } from './money.ts';\nexport const run = (): number => new Till().open();\nexport const stop = (): number => new Till().close();\n",
  'src/loose.ts': "export function loose(x: any): number { return x.total([1]); }\nexport function total(): number { return 0; }\n",
  'test/order.test.ts': "import { test } from 'node:test';\nimport { order } from '../src/order.ts';\nimport { total } from '../src/money.ts';\ntest('orders', () => { order(); });\ntest('totals', () => { total([]); });\ntest('other', () => {});\n",
};
const setup = () => { const repo = tempRepo({ 'README.md': 'x' }); return { repo, base: commit(repo, code) }; };
const edit = (from: string | RegExp, to: string) => (code['src/money.ts'] as string).replace(from, to);

test('the prediction for known code is complete and has nothing extra', () => {
  // What to change, and everything that depends on it, worked out by hand.
  const cases: [string, Files, string[]][] = [
    ['a signature', { 'src/money.ts': edit('total(xs: number[])', 'total(xs: number[], tax: number)') }, ['order', 'page', 'app', 'orders', 'totals']],
    ['a type', { 'src/money.ts': edit('amount: number', 'cents: number') }, ['label']],
    ['a private constant', { 'src/money.ts': edit('FEE = 5', 'FEE = 6') }, ['bill']],
    ['one method', { 'src/money.ts': edit('return 1', 'return 3') }, ['run']],
    ['a removal', { 'src/page.ts': null }, ['app', 'far']],
    ['nothing uses it', { 'src/money.ts': edit('unused(a: string)', 'unused(b: string)') }, []],
    ['only new code', { 'src/new.ts': 'export function fresh(): number { return 1; }\n' }, []],
  ];
  const sum = { correct: 0, missed: 0, wrong: 0 };
  for (const [what, files, expected] of cases) {
    const { repo, base } = setup();
    const p = predict({ repo, base, target: base, head: commit(repo, files) });
    const got = [...p.affected, ...p.tests].map((a) => a.name);
    const missed = expected.filter((n) => !got.includes(n)), wrong = got.filter((n) => !expected.includes(n));
    sum.correct += got.length - wrong.length; sum.missed += missed.length; sum.wrong += wrong.length;
    assert.deepEqual({ missed, wrong }, { missed: [], wrong: [] }, what);
  }
  console.log(`impact on known code: ${sum.correct} correct, ${sum.missed} missed, ${sum.wrong} wrong`);
});

test('each kind of change is told apart, and the inside of a function is not its interface', () => {
  const kinds = (files: Files) => { const { repo, base } = setup(); return predict({ repo, base, target: base, head: commit(repo, files) }).changes.map((c) => [c.name, c.change, isContract(c)]); };
  assert.deepEqual(kinds({ 'src/money.ts': edit('return xs.length', 'return xs.length + 0') }), [['total', 'body', false]]);
  assert.deepEqual(kinds({ 'src/money.ts': edit('In dollars', 'In cents') }), [['total', 'doc', true]]);
  assert.deepEqual(kinds({ 'src/money.ts': edit('xs: number[]', 'xs: string[]') }), [['total', 'signature', true]]);
  assert.deepEqual(kinds({ 'src/money.ts': edit(/export function unused.*\n/, '') }), [['unused', 'removed', true]]);
  assert.deepEqual(kinds({ 'src/money.ts': edit('FEE = 5', 'FEE = 6') }), [['fee', 'body', false]], 'a private value it uses');
  assert.deepEqual(kinds({ 'src/money.ts': `${code['src/money.ts']}export const more = 1;\n` }), [['more', 'added', false]]);
  assert.deepEqual(kinds({ 'src/money.ts': `\n\n// moved down\n${edit('{ return FEE; }', '{\n  return FEE;\n}')}` }), [], 'moving or reformatting is no change');
  const long = `export type Long = { ${Array.from({ length: 60 }, (_, i) => `field${i}: number`).join('; ')} };\n`;
  const { repo } = setup();
  const base = commit(repo, { 'src/long.ts': long });
  assert.deepEqual(predict({ repo, base, target: base, head: commit(repo, { 'src/long.ts': long.replace('field59: number', 'field59: string') }) }).changes.map((c) => c.change), ['signature']);
});

test('a call the compiler cannot follow is listed as uncertain, and steps are counted', () => {
  const { repo, base } = setup();
  const p = predict({ repo, base, target: base, head: commit(repo, { 'src/money.ts': edit('In dollars', 'In cents') }) });
  assert.deepEqual(p.uncertain, [{ text: 'x.total', file: 'src/loose.ts', line: 1 }]);
  assert.deepEqual(p.affected.map((a) => [a.name, a.steps, a.via]), [['order', 1, 'total'], ['page', 2, 'total'], ['app', 3, 'total']]);
});

test('the demo: the shipping change is shown to rely on the cartTotal that changed under it', () => {
  const repo = newShop();
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const patched = (name: string) => { git(repo, 'checkout', '-q', '-b', name, base); git(repo, 'apply', join(import.meta.dirname, `../demo/patches/${name}.patch`)); return commit(repo, {}); };
  const cents = patched('cents'), shipping = patched('shipping');
  const first = predict({ repo, base, target: base, head: cents });
  assert.deepEqual(first.changes.map((c) => [c.name, c.change]), [['cartTotal', 'doc'], ['checkout', 'body'], ['invoice', 'body']]);
  assert.deepEqual(first.affected.filter((a) => a.via === 'cartTotal').map((a) => [a.name, a.edited]), [['checkout', true], ['invoice', true]]);
  assert.deepEqual(first.tests.map((t) => t.name).sort(), ['adds up the cart', 'charges the cart total', 'prints dollars on the invoice']);
  const second = predict({ repo, base, target: cents, head: shipping });
  assert.deepEqual(second.relies.changes.map((c) => [c.name, c.change]), [['cartTotal', 'doc']]);
  assert.match(second.relies.changes[0].after, /in whole cents/);
  assert.deepEqual(second.relies.affected.map((a) => a.name), ['shippingCost', 'a $20 cart pays for shipping', 'a $60 cart ships free']);
  assert.deepEqual(second.changes.map((c) => [c.name, c.change]), [['shippingCost', 'added']], 'what landed meanwhile is not its own change');
});

const NPM = 'env -u NODE_TEST_CONTEXT npm test';
async function shop() {
  const t = await service({ check: NPM, shop: true, impact: true });
  const apply = (id: string, name: string) => git(t.engine.agent(id).worktree!, 'apply', join(import.meta.dirname, `../demo/patches/${name}.patch`));
  const submit = async (id: string, summary: string) => { const r = await t.call(id, 'submit_change', { summary }); assert.ok(r.ok, r.text); return t.engine.lastChange(id)!.id; };
  const reach = (id: number, state: string) => until(`#${id} ${state}, it is ${t.engine.change(id).state}`, () => t.engine.change(id).state === state);
  const of = async (id: number) => await t.impacts!.routes('GET', ['changes', String(id), 'impact'], {}) as any;
  /** Nothing waits for the prediction, so a quick check can finish first. */
  const predicted = async (id: number) => { await until('the prediction', async () => (await of(id)).impact); return (await of(id)).impact; };
  return { ...t, apply, submit, reach, of, predicted };
}

test('an agent in the middle of its work hears once what changed under it, with the new code in place', async () => {
  const t = await shop();
  const [a, b, c] = [await t.add('claude'), await t.add('codex'), await t.add('codex')];
  t.apply(a, 'cents'); t.apply(b, 'shipping');
  t.write(c, 'export const hello = 1;\n', 'src/hello.ts');
  const cents = await t.submit(a, 'Use whole cents');
  t.finish(a);
  await t.reach(cents, 'awaiting');
  await t.queue.land(cents);
  await until('the alert', async () => (await t.of(cents)).alerts.length);
  await settle();
  assert.deepEqual((await t.of(cents)).alerts.map((x: any) => x.agentId), [b], 'nobody else is bothered');
  assert.equal(t.sent(b).length, 1, 'never during its turn');
  t.finish(b);
  await t.heard(b, 2);
  assert.match(t.sent(b)[1], /#1 by Claude 1 has landed[\s\S]*Before:\n\/\/ The price of everything in the cart\.\n[\s\S]*Now:\n\/\/ The price of everything in the cart, in whole cents[\s\S]*your unlanded src\/shipping\.ts uses cartTotal/);
  assert.match(readFileSync(join(t.engine.agent(b).worktree!, 'src/cart.ts'), 'utf8'), /whole cents/);

  // The same change cannot alert again, and it can fix its work before the merge line ever sees it.
  await (t.impacts as any).landed(t.engine.change(cents));
  assert.equal((await t.of(cents)).alerts.length, 1);
  const file = join(t.engine.agent(b).worktree!, 'src/shipping.ts');
  writeFileSync(file, readFileSync(file, 'utf8').replace('>= 50', '>= 5000'));
  const shipping = await t.submit(b, 'Free shipping from $50');
  await t.reach(shipping, 'awaiting');
  assert.deepEqual((await t.predicted(shipping)).relies.changes, [], 'it was written on top of the new code');
});

test('a change that passes before its turn to be predicted still is, so that landing it alerts who relies on it', async () => {
  const t = await shop();
  const [a, b] = [await t.add('claude'), await t.add('codex')];
  t.apply(a, 'cents'); t.apply(b, 'shipping');
  let free = () => {};
  void t.impacts!.next(() => new Promise((ok) => { free = ok; }));
  const cents = await t.submit(a, 'Use whole cents');
  t.finish(a);
  await t.reach(cents, 'awaiting');
  free();
  await t.predicted(cents);
  await t.queue.land(cents);
  await until('the alert', async () => (await t.of(cents)).alerts.length);
  assert.deepEqual((await t.of(cents)).alerts.map((x: any) => x.agentId), [b]);
});

test('an agent whose own edit fails is told only what fails and which of its edits that runs', async () => {
  const t = await shop();
  const a = await t.add('claude');
  const file = join(t.engine.agent(a).worktree!, 'src/cart.ts');
  writeFileSync(file, readFileSync(file, 'utf8').replace(/return /, 'return 1 + '));
  const change = await t.submit(a, 'Break the total');
  t.finish(a);
  await t.reach(change, 'blocked');
  await t.heard(a, 2);
  assert.match(t.sent(a)[1], /This change fails by itself[\s\S]*What fails\. [\s\S]*AssertionError[\s\S]*The failing tests run this code, which you changed: cartTotal \(src\/cart\.ts:\d+\)/);
  assert.doesNotMatch(t.sent(a)[1], /duration_ms|node:internal|worktrees\/integration/, 'nothing it cannot use');
  assert.deepEqual((await t.queue.affected(change, git(t.repo, 'rev-parse', 'HEAD').trim())).sort(), ['test/cart.test.ts', 'test/checkout.test.ts'], 'which tests to run first');
  assert.match((await t.queue.routes('GET', ['changes', String(change)], {}) as any).validation.together.output, /duration_ms[\s\S]*node:internal/, 'the user still sees all of it');
});

test('a blocked change carries the likely cause, and an idle agent gets one turn for alert and evidence', async () => {
  const t = await shop();
  const [a, b] = [await t.add('claude'), await t.add('codex')];
  t.apply(a, 'cents'); t.apply(b, 'shipping');
  const cents = await t.submit(a, 'Use whole cents');
  const shipping = await t.submit(b, 'Free shipping from $50');
  t.finish(a); t.finish(b);
  await t.reach(cents, 'awaiting');
  await t.queue.land(cents);
  await t.reach(shipping, 'blocked');
  await t.heard(b, 2);
  await settle();
  assert.equal(t.sent(b).length, 2);
  assert.match(t.sent(b)[1], /Code you may rely on changed[\s\S]*is blocked and did not land[\s\S]*a \$20 cart pays for shipping[\s\S]*likely cause[\s\S]*in whole cents[\s\S]*relies on it here: shippingCost \(src\/shipping\.ts:4\)/);
  assert.equal(t.engine.change(shipping).impact, 'relies on changed cartTotal');
  const { impact } = await t.of(shipping);
  assert.deepEqual(impact.relies.affected.filter((x: any) => x.kind === 'test').map((x: any) => x.name), ['a $20 cart pays for shipping', 'a $60 cart ships free']);
  await until('the graph', () => t.graph.status().revision === git(t.repo, 'rev-parse', 'orvyn/integration').trim());
});

test('a change inside a function alerts nobody, but marks the context that showed it as out of date', async () => {
  const t = await shop();
  const [a, b] = [await t.add('claude'), await t.engine.createAgent({ provider: 'codex', model: 'm', task: 'Explain cartTotal in src/cart.ts' })];
  await t.heard(b, 1);
  const dir = t.engine.agent(a).worktree!, cart = join(dir, 'src/cart.ts');
  writeFileSync(cart, readFileSync(cart, 'utf8').replace(', 0);', ', 0 + 0);'));
  const id = await t.submit(a, 'Same result');
  t.finish(a);
  await t.reach(id, 'awaiting');
  assert.deepEqual((await t.predicted(id)).changes.map((c: any) => [c.name, c.change]), [['cartTotal', 'body']]);
  assert.equal(t.engine.change(id).impact, 'affects 2');
  await t.queue.land(id);
  const given = async () => await contextRoutes(t.db)('GET', ['context', b], {}) as any;
  await until('stale', async () => (await given()).stale);
  assert.deepEqual((await given()).stale, [{ name: 'cartTotal', change: id }]);
  await settle();
  assert.deepEqual((await t.of(id)).alerts, []);
});

test('an alert that needs no change does not make handed-in work look unfinished', async () => {
  const t = await shop();
  const [a, b] = [await t.add('claude'), await t.add('codex')];
  const cart = join(t.engine.agent(a).worktree!, 'src/cart.ts');
  writeFileSync(cart, readFileSync(cart, 'utf8').replace('everything in the cart', 'all lines in the cart'));
  t.write(b, "import { cartTotal } from './cart.ts';\nexport const empty = () => cartTotal([]);\n", 'src/empty.ts');
  const first = await t.submit(a, 'Clearer words');
  t.finish(a);
  await t.reach(first, 'awaiting');
  const second = await t.submit(b, 'Add empty');
  await t.queue.land(first);
  await t.reach(second, 'awaiting');
  await until('the alert', async () => (await t.of(first)).alerts.length);
  t.finish(b);
  await t.heard(b, 2);
  t.finish(b);
  await t.status(b, 'completed');
  await settle();
  assert.equal(t.sent(b).length, 2, 'no reminder');
  assert.equal(t.engine.lastChange(b)!.id, second);
});

test('without TypeScript a change is tested and lands as before', async () => {
  const t = await service({ check: 'true', impact: true });
  const a = await t.add('claude');
  t.write(a, 'hello\n', 'notes.txt');
  assert.ok((await t.call(a, 'submit_change', { summary: 'Notes' })).ok);
  await until('ready', async () => (await t.change()).state === 'awaiting');
  assert.equal((await t.queue.routes('GET', ['changes', String((await t.change()).id)], {}) as any).validation.together.command, 'true', 'the full check runs though nothing appears affected');
  await t.queue.land((await t.change()).id);
  assert.equal((await t.change()).impact, '');
});

test('an agent can ask what depends on code before it changes it', async () => {
  const t = await shop();
  const a = await t.add('claude');
  const r = await t.call(a, 'get_impact', { id: 'findProduct' });
  assert.ok(r.ok, r.text);
  assert.match(r.text, /Uses it directly:\nfunction src\/cart\.ts#cartTotal \(src\/cart\.ts:\d+\)\nfunction src\/invoice\.ts#invoice[^]*2 steps away:[^]*#checkout[^]*adds up the cart[^]*3 steps away:[^]*charges the cart total/);
  assert.doesNotMatch(r.text, /#cartTotal[^]*#cartTotal/, 'each place once');
  assert.match((await t.call(a, 'get_impact', { id: 'charges the cart total' })).text, /Nothing landed/);
});

test('an agent that is stuck goes on when the code it uses lands', async () => {
  const t = await shop();
  const [a, b] = [await t.add('claude'), await t.add('codex')];
  t.apply(a, 'cents'); t.apply(b, 'shipping');
  const cents = await t.submit(a, 'Use whole cents');
  t.finish(a);
  assert.ok((await t.call(b, 'report_blocker', { reason: 'cartTotal must return cents first' })).ok);
  t.finish(b);
  await t.status(b, 'blocked');
  await t.reach(cents, 'awaiting');
  await t.queue.land(cents);
  await t.heard(b, 2);
  assert.match(t.sent(b)[1], /#1 by Claude 1 has landed/);
  await t.status(b, 'running');
});

/** One changes what a receipt holds, the other counts points from the old one. Every test passes, also with both together. */
async function receipts() {
  const t = await shop();
  const [money, points] = [await t.add('claude'), await t.add('codex')];
  solve('receipt', 'a', t.engine.agent(money).worktree!); solve('receipt', 'b', t.engine.agent(points).worktree!);
  t.write(points, "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { points } from '../src/points.ts';\ntest('one per dollar', () => assert.equal(points({ charged: 12.5, items: 1 }), 12));\n", 'test/points.test.ts');
  return { ...t, money, points };
}

for (const first of ['points', 'money'] as const) test(`whoever lands second checks what no test sees, here after ${first}`, async () => {
  const t = await receipts();
  const [one, two] = first === 'points' ? [t.points, t.money] : [t.money, t.points];
  const early = await t.submit(one, 'First'), late = await t.submit(two, 'Second');
  t.finish(one); t.finish(two);
  await t.reach(early, 'awaiting');
  await t.queue.land(early);
  await until('a verdict', () => ['awaiting', 'blocked'].includes(t.engine.change(late).state));
  assert.equal(t.engine.change(late).state, 'blocked');
  assert.equal(t.engine.change(late).detail, first === 'points' ? 'The check passes, but points landed meanwhile and uses Receipt, which this changes' : 'The check passes, but points uses Receipt, which changed meanwhile');
  assert.equal((await t.queue.routes('GET', ['changes', String(late)], {}) as any).validation.together.code, 0);
  await t.heard(two, 2);
  assert.match(t.sent(two)[1], /`env -u NODE_TEST_CONTEXT npm test` passes[^]*charged: number[^]*charged: \{ amount: number; currency: string \}[^]*points \(src\/points\.ts:3\) uses Receipt/);
  const place = t.engine.agent(two).worktree!;
  assert.match(readFileSync(join(place, 'src/points.ts'), 'utf8') + readFileSync(join(place, 'src/checkout.ts'), 'utf8'), /floor\(receipt\.charged\)[^]*amount: cartTotal/, 'it has the code of both');

  // The graph asks once and does not decide: the same work can land if the agent hands it in again.
  const again = await t.submit(two, 'Still right');
  t.finish(two);
  await t.reach(again, 'awaiting');
  await t.queue.land(again);
  assert.equal(t.engine.change(again).state, 'landed');
});

test('a change that passes is not held for a new description, or if its agent was stopped', async () => {
  const t = await receipts();
  const words = await t.add('claude'), cart = join(t.engine.agent(words).worktree!, 'src/cart.ts');
  writeFileSync(cart, readFileSync(cart, 'utf8').replace('everything in the cart', 'all lines in the cart'));
  t.write(t.points, "import { cartTotal } from './cart.ts';\nexport const empty = () => cartTotal([]);\n", 'src/empty.ts');
  const points = await t.submit(t.points, 'Points'), clearer = await t.submit(words, 'Clearer words'), money = await t.submit(t.money, 'Currency');
  for (const id of [t.points, words, t.money]) t.finish(id);
  await t.status(t.money, 'completed');
  t.engine.stop(t.money);
  for (const id of [points, clearer]) { await t.reach(id, 'awaiting'); await t.queue.land(id); }
  await t.reach(money, 'awaiting');
});
