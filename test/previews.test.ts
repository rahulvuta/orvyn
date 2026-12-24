import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { previewText, type Preview } from '../src/shared/impact.ts';
import { git } from '../spikes/shared.ts';
import { setup, until } from './service.ts';

/** The variable would make the nested `node --test` report to this one. */
const CHECK = 'env -u NODE_TEST_CONTEXT npm test';
const DOC = 'everything in the cart';
const PRICE = 'a $20 cart pays for shipping';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function shop(check = CHECK) {
  const t = await setup({ check, shop: true, impact: true, collide: 20 });
  const [a, b] = [await t.add('claude'), await t.add('codex')];
  /** Outside the repository, so that nothing a test writes there counts as anyone's work. */
  const out = mkdtempSync(join(tmpdir(), 'orvyn-out-'));
  const dir = (id: string) => t.engine.agent(id).worktree!;
  let n = 0;
  const used = (id: string) => t.session(id).o.onEvent({ type: 'tool', id: `t${n++}`, summary: 'Edit', state: 'ok' });
  const edit = (id: string, name: string, from: string, to: string) => { const text = readFileSync(join(dir(id), name), 'utf8'); assert.ok(text.includes(from), from); writeFileSync(join(dir(id), name), text.replace(from, to)); used(id); };
  const patch = (id: string, name: string) => { git(dir(id), 'apply', join(import.meta.dirname, `../demo/patches/${name}.patch`)); used(id); };
  /** New shipping code that relies on the cart total, with a test that does `first` when it loads. */
  const shipping = (id: string, first = '', body = 'assert.equal(shippingCost([]), 5);') => {
    writeFileSync(join(dir(id), 'src/shipping.ts'), "import { cartTotal, type Line } from './cart.ts';\nexport const shippingCost = (lines: Line[]): number => (cartTotal(lines) >= 50 ? 0 : 5);\n");
    writeFileSync(join(dir(id), 'test/shipping.test.ts'), `import assert from 'node:assert/strict';\nimport { appendFileSync, existsSync, writeFileSync } from 'node:fs';\nimport { test } from 'node:test';\nimport { shippingCost } from '../src/shipping.ts';\n${first}\n// It calls the code, so the graph knows that it covers it.\ntest('ships', async () => { shippingCost([]); ${body} });\n`);
    used(id);
  };
  const unship = (id: string) => { rmSync(join(dir(id), 'src/shipping.ts')); rmSync(join(dir(id), 'test/shipping.test.ts')); used(id); };
  const name = (id: string) => t.engine.agent(id).name;
  const one = (): Preview | undefined => t.engine.previews()[0];
  const verdict = async (state: Preview['state'], why?: string) => {
    await until(`${state} ${why ?? ''}`, () => one()?.state === state && !one()!.testing && (why === undefined || one()!.why === why)).catch((e) => { throw new Error(`${e.message}, it is ${JSON.stringify(one())}`); });
    return one()!;
  };
  const told = (id: string) => t.engine.history(id).filter((e) => e.type === 'user' && /when they are combined|cannot join/.test(e.data.text)).map((e) => e.data.text as string);
  const tested = () => existsSync(join(t.home, 'worktrees')) && readdirSync(join(t.home, 'worktrees')).some((f) => f.startsWith('preview-'));
  const file = (name: string) => join(out, name);
  const count = () => (existsSync(file('runs')) ? readFileSync(file('runs'), 'utf8').length : 0);
  const counting = `appendFileSync(${JSON.stringify(file('runs'))}, 'x');`;
  return { ...t, a, b, out, dir, used, edit, patch, shipping, unship, name, one, verdict, told, tested, file, count, counting };
}

/** Everything in a worktree as Git and the disk see it. */
const state = (cwd: string) => [git(cwd, 'status', '--porcelain'), git(cwd, 'rev-parse', 'HEAD'), ...['src/cart.ts', 'src/checkout.ts', 'src/invoice.ts', 'test/cart.test.ts', 'src/shipping.ts', 'test/shipping.test.ts'].map((f) => (existsSync(join(cwd, f)) ? readFileSync(join(cwd, f), 'utf8') : ''))];

test('two changes that break together are found and both told before either hands in', async () => {
  const t = await shop(), { a, b } = t;
  const heard: Preview[][] = [];
  t.engine.subscribe((m) => { if (m.kind === 'previews') heard.push(m.previews); });
  t.patch(a, 'cents'); t.patch(b, 'shipping');
  const before = [state(t.dir(a)), state(t.dir(b))];
  const found = await t.verdict('breaks');
  assert.deepEqual(found, { agents: [a, b].toSorted(), state: 'breaks', testing: false, names: [PRICE], why: '' });
  assert.equal(previewText(found, t.name), `Together, the work of ${found.agents.map(t.name).join(' and ')} fails this test: ${PRICE}`);
  assert.deepEqual((await t.engine.state()).previews, [found]);
  assert.ok(heard.some((p) => p[0]?.testing && p[0].state === 'waiting'), 'the user sees that it is being tested');
  assert.deepEqual(heard.at(-1), [found]);
  assert.deepEqual([state(t.dir(a)), state(t.dir(b))], before, 'no worktree of an agent changes');
  for (const [id, other] of [[a, 'Codex 1'], [b, 'Claude 1']]) {
    assert.equal(t.engine.lastChange(id), undefined);
    assert.equal(t.told(id).length, 1);
    assert.match(t.told(id)[0], new RegExp(`break when they are combined\\. You are ${t.name(id)}\\.[^]*${other} works on: Do it[^]*Command: env -u NODE_TEST_CONTEXT node --test [^]*a \\$20 cart pays for shipping[^]*Nothing is blocked`));
    assert.doesNotMatch(t.told(id)[0], /a \$60 cart|worktrees\/preview-/);
    assert.equal(t.sent(id).length, 1, 'it costs no turn');
    assert.ok((await t.call(id, 'check_change', {})).text.includes(PRICE));
  }
});

test('work that overlaps but fits passes, and nobody is told', async () => {
  const t = await shop(), { a, b } = t;
  t.edit(a, 'src/cart.ts', DOC, `${DOC}, before shipping`); t.patch(b, 'shipping');
  const found = await t.verdict('passes');
  assert.deepEqual([found.names, t.told(a), t.told(b)], [[], [], []]);
  assert.doesNotMatch((await t.call(a, 'check_change', {})).text, /combined/);
});

test('a test that is flaky or fails for one side alone, and a failing setup, are no break', async () => {
  const t = await shop(), { a, b } = t;
  t.edit(a, 'src/cart.ts', DOC, `${DOC}, before shipping`);
  t.shipping(b, '', `if (!existsSync(${JSON.stringify(t.file('flag'))})) { writeFileSync(${JSON.stringify(t.file('flag'))}, ''); assert.fail('the first time'); }`);
  await t.verdict('none', 'It failed once and passed when repeated, so it may be flaky.');
  t.shipping(b, '', 'assert.equal(shippingCost([]), 0);');
  await t.verdict('none', 'These tests already fail without the combination.');
  await t.engine.openProject(t.repo, 'false', CHECK);
  t.shipping(b, '', 'assert.equal(shippingCost([]), 1);');
  await t.verdict('none', 'The setup command failed.');
  assert.deepEqual([t.told(a), t.told(b)], [[], []]);
});

test('a fixed break is cleared, and the same work is not tested twice', async () => {
  const t = await shop(), { a, b } = t;
  t.patch(a, 'cents'); t.patch(b, 'shipping');
  t.edit(b, 'test/shipping.test.ts', "test('a $20", `appendFileSync(${JSON.stringify(t.file('runs'))}, 'x');\ntest('a $20`);
  t.edit(b, 'test/shipping.test.ts', 'import assert', "import { appendFileSync } from 'node:fs';\nimport assert");
  await t.verdict('breaks');
  assert.equal(t.count(), 3, 'twice together and once alone: the other side does not have the file');
  t.edit(b, 'src/shipping.ts', '>= 50', '>= 5000');
  await t.verdict('passes');
  assert.equal(t.count(), 4);
  assert.doesNotMatch((await t.call(a, 'check_change', {})).text, /when they are combined/);
  const [code, check] = ['src/shipping.ts', 'test/shipping.test.ts'].map((f) => readFileSync(join(t.dir(b), f), 'utf8'));
  t.unship(b);
  await until('the overlap ends', () => !t.one());
  writeFileSync(join(t.dir(b), 'src/shipping.ts'), code); writeFileSync(join(t.dir(b), 'test/shipping.test.ts'), check); t.used(b);
  await until('it is back', () => t.one());
  assert.deepEqual([t.one()!.state, t.one()!.testing, t.count()], ['passes', false, 4]);
  // The same break again is shown, but not told again.
  t.edit(b, 'src/shipping.ts', '>= 5000', '>= 50');
  await t.verdict('breaks');
  assert.deepEqual([t.count(), t.told(a).length, t.told(b).length], [7, 1, 1]);
});

test('a removed export that the other imports is a break, though no test can be named', async () => {
  const t = await shop(), { a, b } = t;
  t.edit(a, 'src/catalog.ts', 'export const products', 'const products');
  t.edit(b, 'src/checkout.ts', "import { cartTotal, type Line } from './cart.ts';", "import { cartTotal, type Line } from './cart.ts';\nimport { products } from './catalog.ts';");
  t.edit(b, 'src/checkout.ts', '!lines.length', '!lines.length || !products.length');
  const found = await t.verdict('breaks');
  assert.deepEqual(found.names, ['test/checkout.test.ts']);
  assert.match(t.told(b)[0], /does not provide an export named 'products'/);
});

test('a new test of one agent counts, though what it imports has no link to it any more', async () => {
  const t = await shop(), { a, b } = t;
  t.edit(a, 'src/catalog.ts', 'export const products', 'const products');
  t.write(b, "import { products } from './catalog.ts';\nexport const names = (): string[] => products.map((p) => p.name);\n", 'src/names.ts');
  t.write(b, "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { names } from '../src/names.ts';\ntest('names', () => { assert.equal(names()[0], 'Mug'); });\n", 'test/names.test.ts');
  t.used(b);
  assert.deepEqual((await t.verdict('breaks')).names, ['test/names.test.ts']);
});

test('a pair is tested again without a new edit when the check command changes or other work lands', async () => {
  const t = await shop(''), { a, b } = t;
  t.edit(a, 'src/cart.ts', DOC, `${DOC}, before shipping`); t.shipping(b, t.counting);
  await t.verdict('none', 'Set a check command to have it tested.');
  await t.engine.openProject(t.repo, '', CHECK);
  await t.verdict('passes');
  assert.equal(t.count(), 1);
  const c = await t.add('claude');
  t.write(c, 'mine\n', 'notes.md');
  const { id } = await t.engine.submitChange(c, 'Notes');
  await until('ready', () => t.engine.change(id).state === 'awaiting');
  await t.queue.land(id);
  await until('it is tested on top of what landed', () => t.count() === 2 && !t.one()!.testing);
  assert.equal(t.one()!.state, 'passes');
});

test('a text conflict is shown without running tests, and told only if no overlap already named it', async () => {
  const t = await shop(), { a, b } = t;
  t.write(a, 'yours\n', 'notes.md'); t.write(b, 'mine\n', 'notes.md'); t.used(a); t.used(b);
  assert.deepEqual((await t.verdict('conflicts')).names, ['notes.md']);
  assert.deepEqual([t.told(a), t.told(b)], [[], []], 'the overlap said it already');
  t.edit(a, 'src/cart.ts', ', 0);', ', 0 + 0);'); t.edit(b, 'src/cart.ts', ', 0);', ', 0 * 1);');
  await until('both files', () => t.one()?.names.length === 2);
  assert.deepEqual([t.told(a).length, t.told(b).length], [1, 1]);
  assert.match(t.told(a)[0], /cannot join your unlanded work with that of Codex 1[^]*src\/cart\.ts/);
  assert.doesNotMatch(t.told(a)[0], /notes\.md/);
  assert.ok((await t.call(a, 'check_change', {})).text.includes('cannot join'));
  assert.equal(t.tested(), false);
});

test('without a check command that can be narrowed there is no verdict, and nothing runs', async () => {
  for (const [check, why] of [['', 'Set a check command to have it tested.'], ['true', 'The check command is not one Orvyn can narrow to a few tests, so this is tested when they hand in.']]) {
    const t = await shop(check), { a, b } = t;
    t.patch(a, 'cents'); t.patch(b, 'shipping');
    const found = await t.verdict('none', why);
    assert.equal(previewText(found, t.name), `The work of ${found.agents.map(t.name).join(' and ')} together has no verdict. ${why}`);
    assert.deepEqual([t.tested(), t.told(a), t.told(b)], [false, [], []]);
  }
});

/** A test that notes its process and then waits for a file. */
const hang = (t: Awaited<ReturnType<typeof shop>>, id: string) => t.shipping(id, '', `writeFileSync(${JSON.stringify(t.file('pid'))}, String(process.pid)); for (const end = Date.now() + 60_000; Date.now() < end && !existsSync(${JSON.stringify(t.file('go'))});) await new Promise((r) => setTimeout(r, 20));`);
const running = async (t: Awaited<ReturnType<typeof shop>>) => {
  await until('the test', () => existsSync(t.file('pid')) && readFileSync(t.file('pid'), 'utf8'));
  const pid = Number(readFileSync(t.file('pid'), 'utf8'));
  rmSync(t.file('pid'));
  assert.ok(alive(pid));
  return pid;
};

test('a test is stopped when its overlap ends, when an agent is stopped and when Orvyn quits, and nothing is left', async () => {
  const t = await shop(), { a, b } = t;
  t.edit(a, 'src/cart.ts', DOC, `${DOC}, before shipping`); hang(t, b);
  let pid = await running(t);
  t.unship(b);
  await until('its end with the overlap', () => !alive(pid) && !t.one());
  hang(t, b);
  pid = await running(t);
  t.engine.stop(b);
  await until('its end with the agent', () => !alive(pid));
  assert.deepEqual(t.engine.previews(), []);
  const c = await t.add('codex');
  hang(t, c);
  pid = await running(t);
  await t.previews!.close();
  await until('its end with Orvyn', () => !alive(pid));
  assert.deepEqual([t.one()!.state, t.one()!.testing, t.told(a), t.told(c)], ['waiting', false, [], []]);
});

test('the merge line goes first, and the pair is tested afterwards', async () => {
  const t = await shop(), { a, b } = t;
  t.edit(a, 'src/cart.ts', DOC, `${DOC}, before shipping`); hang(t, b);
  const pid = await running(t);
  const c = await t.add('claude');
  t.write(c, `import { existsSync } from 'node:fs';\nimport { test } from 'node:test';\ntest('slow', async () => { for (const end = Date.now() + 60_000; Date.now() < end && !existsSync(${JSON.stringify(t.file('line'))});) await new Promise((r) => setTimeout(r, 20)); });\n`, 'test/slow.test.ts');
  const change = await t.engine.submitChange(c, 'Slow');
  await until('the preview to stop', () => !alive(pid));
  await sleep(1000);
  assert.deepEqual([t.engine.change(change.id).state, t.one()!.testing, existsSync(t.file('pid'))], ['validating', false, false], 'none starts while the line tests');
  writeFileSync(t.file('line'), '');
  await running(t);
  assert.notEqual(t.engine.change(change.id).state, 'validating');
  writeFileSync(t.file('go'), '');
  await t.verdict('passes');
});

test('after a restart a break is still shown, and neither tested nor told again', async () => {
  const t = await shop(), { a, b } = t;
  t.patch(a, 'cents'); t.patch(b, 'shipping');
  const found = await t.verdict('breaks');
  await t.previews!.close();
  const again = t.start();
  const testing: boolean[] = [];
  again.engine.subscribe((m) => { if (m.kind === 'previews') testing.push(...m.previews.map((p) => p.testing)); });
  assert.deepEqual(again.engine.previews(), [found]);
  assert.ok(again.engine.aside(again.engine.agent(b)).includes(PRICE));
  again.engine.message(b, 'Go on');
  await t.heard(b, 2);
  t.used(b);
  await sleep(60); await again.impacts!.next(async () => {});
  assert.deepEqual(again.engine.previews(), [found]);
  assert.deepEqual([testing, t.told(a).length, t.told(b).length], [[], 1, 1]);
});

test('a stopped preview does not keep the merge line waiting for its predictions', async () => {
  const t = await shop(), head = git(t.repo, 'rev-parse', 'HEAD').trim(), abort = new AbortController();
  const asked = t.impacts!.ask('predict', { repo: t.repo, base: head, target: head, head }, abort.signal);
  abort.abort();
  await assert.rejects(asked, /was stopped/);
});
