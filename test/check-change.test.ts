import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { openGraph, storedFacts } from '../src/server/graph.ts';
import { predict } from '../src/server/impact.ts';
import { startJob } from '../src/server/workers.ts';
import { git, tempRepo } from '../spikes/shared.ts';
import { settle, setup as service, until } from './service.ts';

type Files = Record<string, string | null>;
const put = (dir: string, files: Files) => {
  for (const [name, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(dir, name)); continue; }
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
};
const commit = (repo: string, files: Files) => { put(repo, files); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'change', '--allow-empty'); return git(repo, 'rev-parse', 'HEAD').trim(); };

const money = `/** In dollars. */
export function total(xs: number[]): number { return xs.length; }
export function fee(): number { return 5; }
export type Price = { amount: number };
`;
const code: Files = {
  'tsconfig.json': '{ "compilerOptions": { "strict": true } }',
  'src/money.ts': money,
  'src/order.ts': "import { total, type Price } from './money.ts';\n\nexport function order(): number {\n  return total([1]);\n}\nexport function label(p: Price): string { return String(p.amount); }\n",
  'src/both.ts': "import { fee, total } from './money.ts';\nexport function both(): number {\n  return fee()\n    + total([]);\n}\n",
  'src/page.ts': "import { order } from './order.ts';\nexport function page(): string { return `${order()}`; }\n",
  'src/barrel.ts': "export { fee } from './money.ts';\n",
  'src/loose.ts': 'export function loose(x: any): number { return x.total([1]); }\n',
  'test/order.test.ts': "import { test } from 'node:test';\nimport { order } from '../src/order.ts';\ntest('orders', () => { order(); });\n",
};
const change = (files: Files, start: Files = {}) => {
  const repo = tempRepo({ 'README.md': 'x' }), base = commit(repo, { ...code, ...start });
  return predict({ repo, base, target: base, head: commit(repo, files) });
};

test('a direct user of a changed signature may break, everything else may only act differently', () => {
  const risks = (files: Files) => change(files).affected.map((a) => [a.name, a.risk, a.via, a.usedAt]);
  assert.deepEqual(risks({ 'src/money.ts': money.replace('xs: number[]', 'xs: number[], tax: number') }), [['both', 'break', 'total', 4], ['order', 'break', 'total', 4], ['page', 'behavior', 'total', undefined]]);
  assert.deepEqual(risks({ 'src/money.ts': money.replace('In dollars', 'In cents') }).map(([n, r]) => [n, r]), [['both', 'behavior'], ['order', 'behavior'], ['page', 'behavior']]);
  // `fee` only changed inside, `total` is gone: the worse one is what counts.
  const two = risks({ 'src/money.ts': money.replace('return 5', 'return 6').replace(/export function total.*\n/, '') });
  assert.deepEqual(two.find(([n]) => n === 'both'), ['both', 'break', 'total', 4]);
  assert.deepEqual(risks({ 'src/money.ts': money.replace('return 5', 'return 6') }), [['both', 'behavior', 'fee', 3]]);
});

test('the compiler names what a change breaks in files it does not touch', () => {
  const breaks = (files: Files, start?: Files) => change(files, start).breaks;
  assert.deepEqual(breaks({ 'src/money.ts': money.replace('xs: number[]', 'xs: number[], tax: number') }), [
    { id: 'src/both.ts#both', file: 'src/both.ts', line: 4, message: 'Expected 2 arguments, but got 1.' },
    { id: 'src/order.ts#order', file: 'src/order.ts', line: 4, message: 'Expected 2 arguments, but got 1.' },
  ]);
  assert.deepEqual(breaks({ 'src/money.ts': money.replace('amount', 'cents') }), [{ id: 'src/order.ts#label', file: 'src/order.ts', line: 6, message: "Property 'amount' does not exist on type 'Price'." }]);
  assert.deepEqual(breaks({ 'src/money.ts': money.replace(/export function fee.*\n/, '') })!.map((b) => [b.id, b.line, b.message]), [['src/both.ts', 1, `Module '"./money.ts"' has no exported member 'fee'.`], ['src/barrel.ts', 1, `Module '"./money.ts"' has no exported member 'fee'.`]]);
  assert.deepEqual(breaks({ 'src/order.ts': null })!.map((b) => [b.file, b.message]), [
    ['src/page.ts', "Cannot find module './order.ts' or its corresponding type declarations."], ['test/order.test.ts', "Cannot find module '../src/order.ts' or its corresponding type declarations."],
  ]);
  // An import that was forgotten, in the file that is edited.
  assert.deepEqual(breaks({ 'src/page.ts': 'export function page(): string { return `${order()}`; }\n' }), [{ id: 'src/page.ts#page', file: 'src/page.ts', line: 1, message: "Cannot find name 'order'." }]);
});

test('harmless edits and missing packages are no errors, and settings are the repository\'s own', () => {
  assert.deepEqual(change({ 'src/money.ts': `\n\n${money.replace('xs.length', 'xs.length + 0')}` }).breaks, []);
  // Everything here is fine once the packages are installed, and all of it is new.
  const packages = `import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import express from 'express';
import type { ButtonProps } from 'ui';
import './style.css';
import { total } from './money.ts';
declare global { interface Window { shop: number } }
export interface Props extends ButtonProps { big: boolean }
export class Bus extends EventEmitter { override on(n: string) { this.emit(n); return this; } }
export const app = express();
app.get('/', (req, res) => { res.send(req.query); });
export function Buy(p: Props) { return <button className={p.className} key="a" onClick={(e) => { e.stop(); }}><Row key={1} n={total([1])}>go</Row></button>; }
export function Row(p: { n: number; children: string }) { return <li>{p.children}</li>; }
export function start(r: { bad: string } | { good: number }) {
  const timer = setTimeout(() => new Bus().emit('x'), 5); timer.unref();
  assert.ok('good' in r);
  document.title = window.document.title + process.env.HOME + import.meta.dirname + r.good + Buffer.from('a').length;
}
`;
  assert.deepEqual(change({ 'src/shop.tsx': packages, 'src/style.css': '' }).breaks, []);
  assert.deepEqual(change({ 'src/money.ts': money.replace('xs: number[]', 'xs: string[]') }, { 'src/shop.tsx': packages }).breaks!.filter((b) => b.file === 'src/shop.tsx'), [
    { id: 'src/shop.tsx#Buy', file: 'src/shop.tsx', line: 12, message: "Type 'number' is not assignable to type 'string'." },
  ], 'a real error beside all that is still found');

  const nullable = { 'src/money.ts': money.replace('fee(): number { return 5; }', 'fee(): number | null { return 5; }') };
  assert.deepEqual(change(nullable).breaks!.map((b) => b.message), ["Object is possibly 'null'."]);
  assert.deepEqual(change(nullable, { 'tsconfig.json': '{ "compilerOptions": { "strict": false } }' }).breaks, []);
  assert.deepEqual(change(nullable, { 'tsconfig.json': '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }', 'tsconfig.app.json': '{ "compilerOptions": { "strict": true } }' }).breaks!.length, 1);
});

test('starting from the stored graph, current or outdated, gives the same answer as reading everything', async () => {
  const repo = tempRepo({ 'README.md': 'x' }), old = commit(repo, code);
  const base = commit(repo, { 'src/late.ts': "import { fee } from './barrel.ts';\nexport const late = (): number => fee();\n", 'src/page.ts': null, 'src/globals.d.ts': 'declare const VERSION: string;\n' });
  const head = commit(repo, { 'src/money.ts': money.replace('xs: number[]', 'xs: number[], tax: number').replace('fee(): number { return 5', 'fee(): string { return VERSION') });
  const ask = { repo, base, target: base, head }, whole = predict(ask);
  assert.deepEqual(whole.breaks!.map((b) => `${b.file}:${b.line}`).sort(), ['src/both.ts:3', 'src/both.ts:4', 'src/late.ts:2', 'src/order.ts:4']);
  for (const commit of [old, base]) {
    const graph = join(tempRepo({ x: '' }), 'graph.db');
    await startJob(new URL('../src/server/indexer.ts', import.meta.url), { file: graph, repo, commit, full: false }, () => {}).done;
    const db = openGraph(graph);
    assert.ok(storedFacts(db, repo)!['src/money.ts'].nodes.length);
    db.close();
    assert.deepEqual(predict({ ...ask, graph }), whole);
  }
});

test('JavaScript is checked only where the repository asks for it', () => {
  const start = { 'lib.js': '/** @param {number} a */\nexport function one(a) { return a; }\n', 'use.js': "import { one } from './lib.js';\nexport const x = one(1);\n" };
  const js = (more: Files) => { const repo = tempRepo({ 'README.md': 'x' }), base = commit(repo, { ...start, ...more }); return predict({ repo, base, target: base, head: commit(repo, { 'lib.js': '/** @param {number} a @param {number} b */\nexport function one(a, b) { return a + b; }\n' }) }).breaks; };
  assert.equal(js({}), undefined, 'not checked is not the same as fine');
  assert.deepEqual(js({ 'use.js': `// @ts-check\n${start['use.js']}` })!.map((b) => [b.id, b.line]), [['use.js#x', 3]]);
  assert.deepEqual(js({ 'tsconfig.json': '{ "compilerOptions": { "allowJs": true, "checkJs": true } }' })!.map((b) => [b.id, b.line]), [['use.js#x', 2]]);
});

/** The service on the code above. */
async function shop() {
  const t = await service({ check: 'true', impact: true });
  commit(t.repo, code);
  const edit = (id: string, files: Files) => put(t.engine.agent(id).worktree!, files);
  const land = async (id: string) => {
    assert.ok((await t.call(id, 'submit_change', { summary: 'Edit' })).ok);
    const change = t.engine.lastChange(id)!.id;
    t.finish(id);
    await until('ready', () => t.engine.change(change).state === 'awaiting');
    await t.queue.land(change);
    await until('the alerts', () => (t.impacts as any).get(change));
    await (t.impacts as any).line; await settle(); await (t.impacts as any).line;
    return (await t.impacts!.routes('GET', ['changes', String(change), 'impact'], {}) as any).alerts as { agentId: string; reason: string }[];
  };
  return { ...t, edit, land };
}
/** Without the random marks around it. */
const inside = (text: string) => text.split('\n').slice(1, -1).join('\n');

test('an agent learns what its unsubmitted edits could break, and nothing it does not need', async () => {
  const t = await shop();
  const [a, b] = [await t.add('claude'), await t.add('codex')];
  assert.equal((await t.call(a, 'check_change', {})).text, 'You have not changed anything yet.');
  t.edit(a, { 'src/money.ts': money.replace('xs: number[]', 'xs: number[], tax = 0'), 'src/both.ts': (code['src/both.ts'] as string).replace('total([])', 'total([], 1)') });
  t.edit(b, { 'src/money.ts': money.replace('xs: number[]', 'xs: number[], tax: number'), 'src/new.ts': 'export const fresh = 1;\n' });
  const before = git(t.engine.agent(a).worktree!, 'status', '--porcelain');
  const [first, second] = await Promise.all([t.call(a, 'check_change', {}), t.call(b, 'check_change', {})]);
  assert.equal(inside(first.text), `May break, and you have not edited it (the compiler sees no error, but does not know your packages):
src/order.ts#order, line 4: uses total (signature changed)

Calls the compiler cannot follow, with a name you changed:
x.total at src/loose.ts:1

Still fits, but may behave differently:
src/page.ts#page, 2 steps away

Tests to run:
test/order.test.ts: orders

You changed:
src/both.ts#both: changed inside
src/money.ts#total: signature changed`);
  assert.equal(inside(second.text), `The compiler rejects this now and accepted it before:
src/both.ts#both, line 4: Expected 2 arguments, but got 1.
src/order.ts#order, line 4: Expected 2 arguments, but got 1.

Calls the compiler cannot follow, with a name you changed:
x.total at src/loose.ts:1

Still fits, but may behave differently:
src/page.ts#page, 2 steps away

Tests to run:
test/order.test.ts: orders

You changed:
src/money.ts#total: signature changed
1 new`);
  assert.equal(git(t.engine.agent(a).worktree!, 'status', '--porcelain'), before, 'looking changes nothing');
  assert.match((await t.call(a, 'get_impact', { id: 'total' })).text, /Uses it directly:\nfunction src\/both\.ts#both \(src\/both\.ts:4\)\nfunction src\/order\.ts#order \(src\/order\.ts:4\)\n\n2 steps away:\nfunction src\/page\.ts#page \(src\/page\.ts:2\)/);
});

test('a check says plainly when there is nothing to find, and what stands in its way', async () => {
  const t = await shop();
  const [a, b, c] = [await t.add('claude'), await t.add('codex'), await t.add('codex')];
  t.edit(a, { 'src/new.ts': 'export const fresh = 1;\n' });
  assert.equal(inside((await t.call(a, 'check_change', {})).text), 'Nothing you have not edited depends on this.\n\nYou changed:\n1 new');
  t.edit(b, { 'notes.md': 'hello\n' });
  assert.match((await t.call(b, 'check_change', {})).text, /Your edits change no function, type or exported constant that Orvyn can read/);
  // What lands meanwhile and is used by its own edits.
  t.edit(a, { 'src/new.ts': "import { total } from './money.ts';\nexport function fresh(): number { return total([]); }\n" });
  t.edit(c, { 'src/money.ts': money.replace('In dollars', 'In cents') });
  await t.land(c);
  assert.match((await t.call(a, 'check_change', {})).text, /Landed since you started, and your code relies on it:\nsrc\/money\.ts#total: description changed\. Used by fresh/);
  // A merge that Git could not finish.
  const dir = t.engine.agent(b).worktree!;
  t.edit(b, { 'src/money.ts': money.replace('In dollars', 'In euros') });
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'mine');
  assert.throws(() => git(dir, 'merge', '-q', 'orvyn/integration'));
  assert.deepEqual(await t.call(b, 'check_change', {}), { ok: false, text: 'Resolve the conflict markers first: src/money.ts' });
  rmSync(dir, { recursive: true });
  assert.match((await t.call(b, 'check_change', {})).text, /no worktree/);
});

test('a repository without code Orvyn can read gets a plain answer', async () => {
  const t = await service({ impact: true });
  commit(t.repo, { 'a.ts': null, 'gone.ts': null, 'main.go': 'package main\n' });
  const a = await t.add('claude');
  t.write(a, 'package other\n', 'main.go');
  assert.match((await t.call(a, 'check_change', {})).text, /knows of nothing that depends on them/);
});

test('only code that uses what landed brings an alert, whatever it is called there', async () => {
  const t = await shop();
  const ids: Record<string, string> = {};
  for (const name of ['lands', 'comment', 'same', 'alias', 'loose', 'top', 'idle', 'edits']) ids[name] = await t.add('codex');
  t.edit(ids.comment, { 'src/a.ts': "// total is not used\nexport const a = 'total';\n" });
  t.edit(ids.same, { 'src/b.ts': 'function total(): number { return 1; }\nexport const b = (): number => total();\n' });
  t.edit(ids.alias, { 'src/c.ts': "import { total as t } from './money.ts';\nexport const c = (): number => t([]);\n" });
  t.edit(ids.loose, { 'src/d.ts': 'export function d(x: any): number {\n  return x.total();\n}\n' });
  t.edit(ids.top, { 'src/e.ts': "import { total } from './money.ts';\nconst now = total([]);\nconsole.log(now);\n" });
  t.edit(ids.edits, { 'src/money.ts': money.replace('xs.length', 'xs.length * 2') });
  t.edit(ids.lands, { 'src/money.ts': money.replace('In dollars', 'In cents') });
  const alerts = await t.land(ids.lands);
  assert.deepEqual(Object.fromEntries(alerts.map((a) => [Object.keys(ids).find((k) => ids[k] === a.agentId), a.reason])), {
    alias: 'your unlanded src/c.ts uses total', loose: 'your unlanded src/d.ts may use total (x.total on line 2)', top: 'your unlanded src/e.ts uses total', edits: 'your unlanded src/money.ts edits total',
  });
});

test('if the code cannot be read, any mention of what landed still brings an alert', async () => {
  const t = await shop();
  const [a, b] = [await t.add('claude'), await t.add('codex')];
  const ask = (t.impacts as any).ask.bind(t.impacts);
  (t.impacts as any).ask = (what: string, input: object) => what === 'uses' ? Promise.reject(new Error('broken')) : ask(what, input);
  t.edit(b, { 'src/a.ts': '// total\nexport const a = 1;\n' });
  t.edit(a, { 'src/money.ts': money.replace('In dollars', 'In cents') });
  assert.deepEqual((await t.land(a)).map((x) => [x.agentId, x.reason]), [[b, 'your unlanded src/a.ts names total']]);
});

test('only an agent that has check_change is told to use it before it finishes', async () => {
  const t = await service(), line = /call check_change once your edits are done, before you submit or finish/;
  const { id } = t.team.roles.save({ ...t.team.roles.current('worker'), name: 'No check', tools: ['submit_change'] });
  const told = async (role: string) => line.test(t.session(await t.add('claude', role)).o.instructions);
  assert.deepEqual([await told('worker'), await told(id), await told('architect')], [true, false, false]);
});
