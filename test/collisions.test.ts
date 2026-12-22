import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { overlapText } from '../src/shared/impact.ts';
import { collide } from '../src/server/impact.ts';
import { git, tempRepo } from '../spikes/shared.ts';
import { settle, setup, until } from './service.ts';

type Files = Record<string, string | null>;
const commit = (repo: string, files: Files, from?: string) => {
  if (from) git(repo, 'checkout', '-q', '--detach', from);
  for (const [name, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(repo, name)); continue; }
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), body);
  }
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'change', '--allow-empty');
  return git(repo, 'rev-parse', 'HEAD').trim();
};

const money = `/** In dollars. */
export function total(xs: number[]): number {
  return xs.length;
}

/** A flat fee. */
export function fee(): number {
  return 5;
}

/** What is left. */
export function rest(): number {
  return 1;
}
`;
const notes = Array.from({ length: 12 }, (_, i) => `line ${i + 1}\n`).join('');
const code: Files = {
  'src/money.ts': money,
  'src/order.ts': "import { total } from './money.ts';\nexport function order(): number { return total([1]); }\n",
  'src/other.ts': 'export function total(): number { return 0; }\nexport function mine(): number { return total(); }\n',
  'src/loose.ts': 'export function loose(x: any): number { return x.total([1]); }\n',
  'src/server.ts': "import express from 'express';\nconst app = express();\nexport function answer(req: any, res: any) { res.json(1); }\napp.get('/total', answer);\n",
  'src/page.ts': "export function page() { return fetch('/total'); }\n",
  'notes.md': notes, 'logo.bin': '\0one',
};
const names = (id: string) => ({ a: 'Claude 1', b: 'Codex 1' })[id]!;
const signature = money.replace('xs: number[]', 'xs: number[], tax: number');
const between = (a: Files, b: Files, links?: object) => {
  const repo = tempRepo({ 'README.md': 'x' }), base = commit(repo, code);
  const work = [{ agent: 'a', base, head: commit(repo, a, base) }, { agent: 'b', base, head: commit(repo, b, base) }];
  if (links) { mkdirSync(join(repo, '.orvyn')); writeFileSync(join(repo, '.orvyn/links.json'), JSON.stringify(links)); }
  return collide({ repo, target: base, work }).map((o) => overlapText(o, names));
};

test('two agents overlap if they change the same symbol, or if one uses what the other changes for its users', () => {
  assert.deepEqual(between({ 'src/money.ts': money.replace('return 5', 'return 6') }, { 'src/money.ts': money.replace('return 5', 'return 7') }), ['Claude 1 and Codex 1 both change fee (src/money.ts:7)']);
  const uses = { 'src/order.ts': "import { total } from './money.ts';\n// more\nexport function order(): number { return total([1, 2]); }\n" };
  assert.deepEqual(between({ 'src/money.ts': signature }, uses), ['Codex 1 uses total at src/order.ts:3, and Claude 1 changes its signature at src/money.ts:2']);
  assert.deepEqual(between(uses, { 'src/money.ts': money.replace('In dollars', 'In cents') }), ['Claude 1 uses total at src/order.ts:3, and Codex 1 changes its description at src/money.ts:2']);
  assert.deepEqual(between({ 'src/new.ts': "import { fee } from './money.ts';\nexport const twice = (): number => fee() * 2;\n" }, { 'src/money.ts': money.replace(/\/\*\* A flat fee[^]*?\n}\n/, '') }), ['Claude 1 uses fee at src/new.ts:2, and Codex 1 removes it at src/money.ts:7']);
});

test('nothing is said about code that is not really connected', () => {
  const body = { 'src/money.ts': money.replace('return xs.length', 'return xs.length + 0') };
  assert.deepEqual(between(body, { 'src/order.ts': "import { total } from './money.ts';\nexport function order(): number { return total([1, 2]); }\n" }), [], 'only the inside of a function changed');
  assert.deepEqual(between({ 'src/money.ts': signature }, { 'src/other.ts': 'export function total(): number { return 1; }\nexport function mine(): number { return total() + 1; }\n' }), [], 'the same name in another file');
  assert.deepEqual(between({ 'src/money.ts': signature }, { 'src/loose.ts': 'export function loose(x: any): number { return x.total([1, 2]); }\n' }), [], 'a call that only has the name');
  assert.deepEqual(between({ 'src/server.ts': (code['src/server.ts'] as string).replace('res: any', 'res: any, next: any') }, { 'src/page.ts': "export function page() { return fetch('/total').then((r) => r.json()); }\n" }), [], 'a link made by a route name');
  assert.deepEqual(between(body, { 'src/money.ts': money.replace('return 1;', 'return 2;') }), [], 'different functions of one file');
  assert.deepEqual(between(body, body), [], 'the same edit');
});

test('a link the user added counts, and one they removed does not', () => {
  const loose = { 'src/loose.ts': 'export function loose(x: any): number { return x.total([1, 2]); }\n' }, order = { 'src/order.ts': "import { total } from './money.ts';\nexport function order(): number { return total([1, 2]); }\n" };
  assert.deepEqual(between({ 'src/money.ts': signature }, loose, { add: [{ from: 'src/loose.ts#loose', to: 'src/money.ts#total' }] }), ['Codex 1 uses total at src/loose.ts:1, and Claude 1 changes its signature at src/money.ts:2']);
  assert.deepEqual(between({ 'src/money.ts': signature }, order, { remove: [{ from: 'src/order.ts', to: 'src/money.ts#total' }] }), []);
});

test('files without symbols overlap only where Git cannot join them', () => {
  assert.deepEqual(between({ 'notes.md': notes.replace('line 3', 'three') }, { 'notes.md': notes.replace('line 3', 'drei') }), ['Claude 1 and Codex 1 edit the same part of notes.md:3']);
  assert.deepEqual(between({ 'notes.md': notes.replace('line 3', 'three') }, { 'notes.md': notes.replace('line 11', 'eleven') }), []);
  assert.deepEqual(between({ 'notes.md': null }, { 'notes.md': `${notes}more\n` }), ['Claude 1 and Codex 1 edit the same part of notes.md']);
  assert.deepEqual(between({ 'logo.bin': '\0two' }, { 'logo.bin': '\0three' }), ['Claude 1 and Codex 1 edit the same part of logo.bin']);
  assert.deepEqual(between({ 'new.md': 'one\n' }, { 'new.md': 'two\n' }), ['Claude 1 and Codex 1 edit the same part of new.md:1']);
  assert.deepEqual(between({ 'src/money.ts': money.replace('/** A flat fee. */\n', '/** A flat fee. */\n// one\n') }, { 'src/money.ts': money.replace('/** A flat fee. */\n', '/** A flat fee. */\n// two\n') }), ['Claude 1 and Codex 1 edit the same part of src/money.ts:7'], 'code too');
});

test('what has landed is not the edit of an agent that already has it', () => {
  const repo = tempRepo({ 'README.md': 'x' }), base = commit(repo, code);
  const landed = commit(repo, { 'src/money.ts': signature, 'notes.md': notes.replace('line 3', 'three') }, base);
  const a = { agent: 'a', base: landed, head: commit(repo, { 'notes.md': notes.replace('line 3', 'three').replace('line 11', 'eleven') }, landed) };
  const old = (files: Files) => collide({ repo, target: landed, work: [a, { agent: 'b', base, head: commit(repo, files, base) }] }).map((o) => overlapText(o, names));
  assert.deepEqual(old({ 'src/order.ts': "import { total } from './money.ts';\nexport function order(): number { return total([1, 2]); }\n" }), []);
  assert.deepEqual(old({ 'notes.md': notes.replace('line 3', 'drei') }), [], 'that is between the second and what landed');
  assert.deepEqual(old({ 'notes.md': notes.replace('line 11', 'elf') }), ['Claude 1 and Codex 1 edit the same part of notes.md:11']);
});

async function shop() {
  const t = await setup({ check: 'true', shop: true, impact: true, collide: 20 });
  const [a, b] = [await t.add('claude'), await t.add('codex')];
  const file = (id: string, name: string) => join(t.engine.agent(id).worktree!, name);
  let n = 0;
  const used = (id: string) => t.session(id).o.onEvent({ type: 'tool', id: `t${n++}`, summary: 'Edit', state: 'ok' });
  const edit = (id: string, name: string, from: string, to: string) => { const text = readFileSync(file(id, name), 'utf8'); assert.ok(text.includes(from)); writeFileSync(file(id, name), text.replace(from, to)); used(id); };
  const open = () => t.engine.overlaps().map((o) => overlapText(o, (id) => t.engine.agent(id).name));
  const told = (id: string) => t.engine.history(id).filter((e) => e.type === 'user' && /Your edits overlap/.test(e.data.text)).map((e) => e.data.text as string);
  /** Looks again now, whether or not something changed. */
  const look = async () => { await new Promise((r) => setTimeout(r, 60)); await t.impacts!.next(async () => {}); };
  return { ...t, a, b, file, used, edit, open, told, look };
}
const SHIPPING = "import { cartTotal, type Line } from './cart.ts';\nexport const shipping = (lines: Line[]): number => (cartTotal(lines) >= 50 ? 0 : 5);\n";

test('both agents and the user are told once while both still work, and it ends when one lands', async () => {
  const t = await shop(), { a, b } = t;
  const heard: string[][] = [];
  t.engine.subscribe((m) => { if (m.kind === 'overlaps') heard.push(m.overlaps.map((o) => o.name)); });
  t.edit(a, 'src/cart.ts', 'everything in the cart', 'everything in the cart, in cents');
  await t.look();
  assert.deepEqual(t.open(), [], 'the other has no edits');
  t.write(b, SHIPPING, 'src/shipping.ts'); t.used(b);
  await until('the overlap', () => t.open().length);
  const why = 'Codex 1 uses cartTotal at src/shipping.ts:2, and Claude 1 changes its description at src/cart.ts:6';
  assert.deepEqual(t.open(), [why]);
  assert.deepEqual((await t.engine.state()).overlaps.map((o) => o.agents), [[b, a]]);
  for (const id of [a, b]) { assert.equal(t.told(id).length, 1); assert.ok(t.told(id)[0].includes(why)); assert.equal(t.sent(id).length, 1, 'never during its turn'); }
  assert.match(t.told(b)[0], /unlanded work of Claude 1\. You are Codex 1\.[^]*Claude 1 works on: Do it[^]*through send_message/);

  // At work it hears it from the tools about its own edits.
  assert.ok((await t.call(b, 'check_change', {})).text.includes(why));
  assert.ok(!(await t.call(b, 'query_graph', { search: 'cart' })).text.includes(why));

  // More edits of the same kind, and a restart, tell nobody again.
  t.edit(b, 'src/shipping.ts', '50', '60');
  await t.look();
  assert.deepEqual([t.open().length, t.told(a).length, t.told(b).length], [1, 1, 1]);
  const submitted = await t.call(a, 'submit_change', { summary: 'Cents' });
  assert.ok(submitted.text.includes(why));
  t.finish(a);
  await until('ready', () => t.engine.lastChange(a)!.state === 'awaiting');
  await settle();
  assert.equal(t.sent(a).length, 1, 'it costs no turn');

  // A new one between the same two is told by itself.
  t.write(b, 'mine\n', 'notes.md'); t.write(a, 'yours\n', 'notes.md'); t.used(b); t.used(a);
  await until('the second overlap', () => t.open().length === 2);
  assert.equal(t.told(b).length, 2);
  assert.ok(!t.told(b)[1].includes('cartTotal'));
  await t.queue.land(t.engine.lastChange(a)!.id);
  assert.deepEqual(t.open(), []);
  assert.deepEqual(heard.at(-1), []);
});

test('an overlap that goes away is no longer shown, and coming back after a restart it is not told again', async () => {
  const t = await shop(), { a, b } = t;
  t.edit(a, 'src/cart.ts', ', 0);', ', 0 + 0);'); t.edit(b, 'src/cart.ts', ', 0);', ', 0 * 1);');
  await until('the overlap', () => t.open().length);
  assert.deepEqual(t.open(), ['Claude 1 and Codex 1 both change cartTotal (src/cart.ts:6)']);
  t.edit(b, 'src/cart.ts', ', 0 * 1);', ', 0);');
  await until('its end', () => !t.open().length);
  t.edit(b, 'src/cart.ts', ', 0);', ', 0 * 1);');
  await until('it is back', () => t.open().length);
  const again = t.start();
  assert.equal(again.engine.overlaps().length, 1, 'still shown after a restart');
  again.engine.message(b, 'Go on');
  await t.heard(b, 2);
  assert.match(t.sent(b)[1], /Your edits overlap[^]*Go on/, 'the next turn starts with it');
  t.edit(b, 'src/cart.ts', '0 * 1', '0 * 2');
  await new Promise((r) => setTimeout(r, 60)); await again.impacts!.next(async () => {});
  assert.deepEqual([t.told(a).length, t.told(b).length, again.engine.overlaps().length], [1, 1, 1]);
  again.engine.stop(b);
  assert.deepEqual(again.engine.overlaps(), []);
});
