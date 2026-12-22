import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { isContract } from '../src/shared/impact.ts';
import { predict } from '../src/server/impact.ts';
import { git, tempRepo } from '../spikes/shared.ts';
import { newShop } from './service.ts';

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
