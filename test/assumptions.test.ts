import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assumptionText, type Assumption } from '../src/shared/impact.ts';
import { Roles } from '../src/server/roles.ts';
import { git } from '../spikes/shared.ts';
import { setup, until } from './service.ts';

/** The variable would make the nested `node --test` report to this one. */
const CHECK = 'env -u NODE_TEST_CONTEXT npm test';
const PATH = 'test/dollars.test.ts';
const SYMBOL = 'src/cart.ts#cartTotal';
const MUG = "cartTotal([{ productId: 'mug', quantity: 1 }])";
const DOLLARS = `assert.equal(${MUG}, 12.5);`;
const ALREADY = 'It already fails on the code as it was, so it says nothing about the change.';
const FLAKY = 'It failed once and passed when repeated, so it may be flaky.';

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The test an agent states. `n` counts how often it has run, itself included. */
const stated = (body = DOLLARS, first = '', name = "'returns dollars'") => `import assert from 'node:assert/strict';\nimport { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';\nimport { test } from 'node:test';\nimport { cartTotal } from '../src/cart.ts';\n${first}\ntest(${name}, async () => { ${body} });\n`;

/** Claude 1 changes the cart total and Codex 1 writes shipping code on it, without a test of its own. */
async function shop(o: { check?: string; role?: string; prepare?: (repo: string) => void; changes?: boolean } = {}) {
  const t = await setup({ check: o.check ?? CHECK, shop: true, impact: true, collide: 20 });
  o.prepare?.(t.repo);
  if (o.role) t.team.roles.save({ ...t.team.roles.current('worker'), name: 'Without', tools: o.role.split(' ') });
  const without = t.team.roles.list().find((r) => r.name === 'Without');
  const [a, b] = [await t.add('claude'), await t.add('codex', without?.id)];
  const out = mkdtempSync(join(tmpdir(), 'orvyn-out-'));
  const file = (name: string) => join(out, name);
  const dir = (id: string) => t.engine.agent(id).worktree!;
  let n = 0;
  const used = (id: string) => t.session(id).o.onEvent({ type: 'tool', id: `t${n++}`, summary: 'Edit', state: 'ok' });
  const patch = (id: string, name: string, ...args: string[]) => { git(dir(id), 'apply', ...args, join(import.meta.dirname, `../demo/patches/${name}.patch`)); used(id); };
  const edit = (id: string, path: string, from: string, to: string) => { const text = readFileSync(join(dir(id), path), 'utf8'); assert.ok(text.includes(from), from); writeFileSync(join(dir(id), path), text.replace(from, to)); used(id); };
  const cents = () => patch(a, 'cents');
  /** It still returns dollars, but says more: others rely on a changed description, and nothing breaks. */
  const reword = (to = 'everything in the cart, before shipping') => edit(a, 'src/cart.ts', 'everything in the cart', to);
  const shipping = () => patch(b, 'shipping', '--exclude=test/shipping.test.ts');
  const events = (id: string, pattern: RegExp) => t.engine.history(id).filter((e) => e.type === 'user' && pattern.test(e.data.text)).map((e) => e.data.text as string);
  const told = (id: string) => events(id, /breaks what|cannot be used/);
  const overlapped = async () => { await until('the overlap', () => t.engine.overlaps().some((x) => x.how === 'uses') && events(b, /overlap with unlanded/).length); return [events(a, /overlap with unlanded/)[0], events(b, /overlap with unlanded/)[0]]; };
  const state = (test = stated(), args: object = {}) => t.call(b, 'state_assumption', { about: 'cartTotal', path: PATH, test, ...args });
  const one = (): Assumption | undefined => t.engine.assumptions()[0];
  const verdict = async (wanted: Assumption['state'], why?: string) => {
    await until(`${wanted} ${why ?? ''}`, () => one()?.state === wanted && !one()!.testing && (why === undefined || one()!.why === why)).catch((e) => { throw new Error(`${e.message}, it is ${JSON.stringify(one())}`); });
    return one()!;
  };
  const counting = (name = 'runs') => `appendFileSync(${JSON.stringify(file(name))}, 'x');\nconst n = readFileSync(${JSON.stringify(file(name))}, 'utf8').length;`;
  const count = (name = 'runs') => (existsSync(file(name)) ? readFileSync(file(name), 'utf8').length : 0);
  const name = (id: string) => t.engine.agent(id).name;
  if (o.changes !== false) { cents(); shipping(); }
  return { ...t, a, b, out, file, dir, used, patch, edit, cents, reword, shipping, events, told, overlapped, state, one, verdict, counting, count, name };
}

test('an assumption finds what no test of either covers, tells both once, and lands nowhere', async () => {
  const t = await shop(), { a, b } = t;
  const [toA, toB] = await t.overlapped();
  assert.match(toB, /state that with state_assumption[^]*already written for their change, skip this[^]*src\/cart\.ts#cartTotal/);
  assert.doesNotMatch(toA, /state_assumption/);
  await until('the preview, which no test breaks', () => ['passes', 'none'].includes(t.engine.previews()[0]?.state ?? '') && !t.engine.previews()[0].testing);
  const heard: Assumption[][] = [];
  t.engine.subscribe((m) => { if (m.kind === 'assumptions') heard.push(m.assumptions); });
  const text = stated(DOLLARS, t.counting());
  const r = await t.state(text);
  assert.ok(r.ok, r.text);
  assert.match(r.text, /^Stored\..*the work of Claude 1/);
  const found = await t.verdict('broken');
  assert.deepEqual(found, { by: b, of: a, id: SYMBOL, name: 'cartTotal', state: 'broken', testing: false, names: ['returns dollars'], why: '', path: PATH, test: text });
  assert.equal(assumptionText(found, t.name), 'Codex 1 expects something of cartTotal that Claude 1 changes: returns dollars');
  assert.equal(t.count(), 4, 'on the landed code, twice with the change, and on the landed code again');
  assert.deepEqual((await t.engine.state()).assumptions, [found]);
  assert.ok(heard.some((x) => x[0]?.testing && x[0].state === 'waiting'), 'the user sees that it is being tested');
  assert.deepEqual(heard.at(-1), [found]);
  assert.match(t.told(a)[0], /breaks what Codex 1 said their code needs\. You are Claude 1\.[^]*test\/dollars\.test\.ts:\nimport assert[^]*Command: env -u NODE_TEST_CONTEXT node --test test\/dollars\.test\.ts[^]*returns dollars[^]*1250 !== 12\.5[^]*nothing is blocked/);
  assert.match(t.told(b)[0], /Claude 1's unlanded work breaks what you said your code needs\. You are Codex 1\.[^]*returns dollars/);
  assert.doesNotMatch(t.told(a)[0], /worktrees\/preview-/);
  for (const id of [a, b]) {
    assert.deepEqual([t.told(id).length, t.sent(id).length], [1, 1], 'quiet: no extra turn');
    assert.equal(existsSync(join(t.dir(id), PATH)), false);
    assert.doesNotMatch(git(t.dir(id), 'status', '--porcelain'), /dollars/);
  }
  assert.equal(git(t.repo, 'log', '--branches', '--tags', '--oneline', '--', PATH), '', 'the commit with it is on no branch');
  const asked = (await t.call(b, 'check_change', {})).text;
  assert.match(asked, /returns dollars/);
  assert.doesNotMatch(asked, /state that with state_assumption/, 'it is not asked for what it stated');

  await t.previews!.close();
  const again = t.start();
  assert.deepEqual(again.engine.assumptions(), [found]);
  assert.ok(again.engine.aside(again.engine.agent(a)).includes('1250 !== 12.5'));
  again.engine.message(b, 'Go on');
  await t.heard(b, 2);
  t.used(b);
  await sleep(100); await again.impacts!.next(async () => {});
  assert.deepEqual(again.engine.assumptions(), [found]);
  assert.deepEqual([t.count(), t.told(a).length, t.told(b).length], [4, 1, 1]);
  const { id } = await again.engine.submitChange(b, 'Shipping');
  const change = again.engine.lastChange(b)!;
  assert.equal(change.id, id);
  assert.equal(git(t.repo, 'diff', '--name-only', change.base, change.head).trim(), 'src/shipping.ts');
});

test('a role without the tool is not asked, and without a command that can be narrowed nobody is', async () => {
  for (const o of [{ role: 'send_message submit_change' }, { check: 'true' }, { check: '' }]) {
    const t = await shop(o);
    const [toA, toB] = await t.overlapped();
    assert.doesNotMatch(`${toA}${toB}`, /state_assumption/);
    assert.equal(t.session(t.b).o.mcp!.tools.includes('state_assumption'), !o.role);
    if (o.role) assert.equal((await t.state()).ok, false);
    else assert.match((await t.state()).text, /no check command that Orvyn can narrow/);
    assert.deepEqual(t.engine.assumptions(), []);
  }
});

test('a wrong assumption is only its author\'s business, one that holds is nobody\'s, and a flaky one says nothing', async () => {
  const t = await shop({ changes: false }), { a, b } = t;
  t.reword(); t.shipping();
  await t.overlapped();
  await t.state(stated(`assert.equal(${MUG}, 99);`));
  const wrong = await t.verdict('discarded', ALREADY);
  assert.equal(assumptionText(wrong, t.name), `What Codex 1 expects of cartTotal cannot be tested. ${ALREADY}`);
  assert.deepEqual([t.told(a).length, t.told(b).length, t.sent(b).length], [0, 1, 1]);
  assert.match(t.told(b)[0], /cannot be used\. It already fails[^]*returns dollars[^]*12\.5 !== 99/);

  await t.state();
  const holds = await t.verdict('holds');
  assert.equal(assumptionText(holds, t.name), 'What Codex 1 expects of cartTotal still holds with the work of Claude 1');
  // Fails only the first time it runs with the change.
  await t.state(stated('assert.notEqual(n, 2);', t.counting('once')));
  await t.verdict('none', FLAKY);
  assert.equal(t.count('once'), 3);
  // Fails both times with the change, but not the same test.
  await t.state(stated('assert.ok(n !== 2 && n !== 3);', t.counting('names'), '`run ${n}`'));
  await t.verdict('none', FLAKY);
  assert.equal(t.count('names'), 3);
  // Fails from its second run on, so also on the landed code where it passed before.
  await t.state(stated('assert.ok(n < 2);', t.counting('later')));
  await t.verdict('none', FLAKY);
  assert.equal(t.count('later'), 4);
  assert.deepEqual([t.told(a).length, t.told(b).length], [0, 1]);

  await t.state();
  await t.verdict('holds');
  await t.engine.openProject(t.repo, '! grep -q "before shipping" src/cart.ts', CHECK);
  await t.verdict('none', 'The setup command failed.');
  await t.engine.openProject(t.repo, 'false', CHECK);
  await t.verdict('discarded', 'The setup command failed.');
  assert.equal(t.told(a).length, 0);
});

test('a replaced or withdrawn assumption is cleared, the same text is not told twice, and only the other\'s work runs it again', async () => {
  const t = await shop(), { a, b } = t;
  await t.overlapped();
  const dollars = stated(DOLLARS, t.counting());
  await t.state(dollars);
  await t.verdict('broken');
  assert.equal(t.count(), 4);

  await t.state(stated('assert.equal(cartTotal([]), 0);'), { about: SYMBOL, path: 'test/empty.test.ts' });
  await t.verdict('holds');
  assert.equal(t.engine.assumptions().length, 1);
  assert.doesNotMatch((await t.call(a, 'check_change', {})).text, /returns dollars/);
  await t.state(dollars);
  await t.verdict('broken');
  assert.deepEqual([t.count(), t.told(a).length, t.told(b).length], [4, 1, 1], 'known, so neither run nor told again');

  t.edit(b, 'src/shipping.ts', '>= 50', '>= 60');
  await sleep(200); await t.impacts!.next(async () => {});
  assert.deepEqual([t.count(), t.one()!.state], [4, 'broken']);
  t.edit(a, 'src/cart.ts', 'so sums are exact', 'so that sums are exact');
  await until('it runs with the new work', () => t.count() === 8 && !t.one()!.testing);
  assert.deepEqual([t.one()!.state, t.told(a).length, t.told(b).length], ['broken', 1, 1]);

  assert.deepEqual(await t.state('', { withdraw: true }).then((r) => [r.ok, r.text.split('\n')[0]]), [true, 'Withdrawn.']);
  assert.deepEqual(t.engine.assumptions(), []);
  assert.doesNotMatch(t.engine.aside(t.engine.agent(a)), /returns dollars/);
  assert.match((await t.state('', { withdraw: true })).text, /stated nothing/);

  // Its overlap ends: gone from the screen, kept for later.
  await t.state(dollars);
  await t.verdict('broken');
  rmSync(join(t.dir(b), 'src/shipping.ts')); t.used(b);
  await until('the overlap ends', () => !t.one());
  assert.doesNotMatch(t.engine.aside(t.engine.agent(a)), /returns dollars/);
  const kept = t.db.prepare("SELECT evidence FROM assumptions WHERE path = ? AND stated").get(PATH) as { evidence: string };
  assert.match(kept.evidence, /1250 !== 12\.5/);
});

test('a path that is not a new test file of the project is refused, and so is a long test', async () => {
  const link = (repo: string) => { mkdirSync(join(repo, 'test'), { recursive: true }); symlinkSync('../src', join(repo, 'test/link')); git(repo, 'add', '-A'); git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'link'); };
  const t = await shop({ prepare: link }), { a, b } = t;
  await t.overlapped();
  writeFileSync(join(t.dir(a), 'test/theirs.test.ts'), '// theirs\n');
  writeFileSync(join(t.dir(b), 'test/mine.test.ts'), '// mine\n');
  const outside = t.file('x.test.ts');
  const paths = ['', outside, '../x.test.ts', 'test/../../x.test.ts', 'test//x.test.ts', './test/x.test.ts', '.git/hooks/x.test.ts', 'test/.GIT/x.test.ts', 'node_modules/x/a.test.ts', 'test\\x.test.ts', 'test/x\n.test.ts', 'test/*.test.ts', 'test/x y.test.ts',
    'src/helper.ts', 'test/cart.test.ts', 'test/Cart.test.ts', 'Test/new.test.ts', 'test/link/x.test.ts', 'src/cart.ts/x.test.ts', 'test/theirs.test.ts', 'test/Mine.test.ts'];
  for (const path of paths) assert.equal((await t.state(stated(), { path })).ok, false, JSON.stringify(path));
  for (const text of ['', '  ', 'x'.repeat(4001), 'a\0b']) assert.equal((await t.state(text)).ok, false, JSON.stringify(text.slice(0, 5)));
  assert.match((await t.state(stated(), { about: 'nothing' })).text, /No open overlap/);
  assert.match((await t.call(a, 'state_assumption', { about: 'cartTotal', path: PATH, test: stated() })).text, /No open overlap/, 'only what your own code uses');
  assert.equal((t.db.prepare('SELECT count(*) AS n FROM assumptions').get() as { n: number }).n, 0);
  assert.equal(existsSync(outside), false);
  assert.equal((await t.state('x'.repeat(4000))).ok, true);
});

/** A test that notes its process and then waits for a file. */
const hang = (t: Awaited<ReturnType<typeof shop>>) => stated(`writeFileSync(${JSON.stringify(t.file('pid'))}, String(process.pid)); for (const end = Date.now() + 60_000; Date.now() < end && !existsSync(${JSON.stringify(t.file('go'))});) await new Promise((r) => setTimeout(r, 20));`);
const running = async (t: Awaited<ReturnType<typeof shop>>) => {
  await until('the test', () => existsSync(t.file('pid')) && readFileSync(t.file('pid'), 'utf8'));
  const pid = Number(readFileSync(t.file('pid'), 'utf8'));
  rmSync(t.file('pid'));
  assert.ok(alive(pid));
  return pid;
};

test('a hanging assumption is stopped when its overlap ends and on close, and the merge line goes first', async () => {
  const t = await shop(), { a, b } = t;
  await t.overlapped();
  await t.state(hang(t));
  let pid = await running(t);
  const code = readFileSync(join(t.dir(b), 'src/shipping.ts'), 'utf8');
  rmSync(join(t.dir(b), 'src/shipping.ts')); t.used(b);
  await until('its end with the overlap', () => !alive(pid) && !t.one());
  writeFileSync(join(t.dir(b), 'src/shipping.ts'), code); t.used(b);
  pid = await running(t);

  const c = await t.add('claude');
  writeFileSync(join(t.dir(c), 'test/slow.test.ts'), `import { existsSync } from 'node:fs';\nimport { test } from 'node:test';\ntest('slow', async () => { for (const end = Date.now() + 60_000; Date.now() < end && !existsSync(${JSON.stringify(t.file('line'))});) await new Promise((r) => setTimeout(r, 20)); });\n`);
  const change = await t.engine.submitChange(c, 'Slow');
  await until('the assumption to stop', () => !alive(pid));
  await sleep(1000);
  assert.deepEqual([t.engine.change(change.id).state, t.one()!.testing, existsSync(t.file('pid'))], ['validating', false, false], 'none starts while the line tests');
  writeFileSync(t.file('line'), '');
  pid = await running(t);
  assert.notEqual(t.engine.change(change.id).state, 'validating');
  await t.previews!.close();
  await until('its end with Orvyn', () => !alive(pid));
  assert.deepEqual([t.one()!.state, t.one()!.testing, t.told(a), t.told(b)], ['waiting', false, [], []]);
});

test('a role from an earlier Orvyn gets the tool, and an edited one stays yours', async () => {
  const { db, team } = await setup(), names = { all: [], writing: [] };
  db.prepare("UPDATE roles SET version = 2, tools = replace(tools, '\"state_assumption\",', '') WHERE id = 'worker'").run();
  const later = new Roles(db, names);
  assert.ok(later.current('worker').tools.includes('state_assumption'));
  assert.equal(later.current('worker').version, 3);
  assert.equal(later.current('reviewer').tools.includes('state_assumption'), false);
  team.roles.save({ ...later.current('worker'), tools: later.current('worker').tools.filter((x) => x !== 'state_assumption') }, 'worker');
  assert.equal(new Roles(db, names).current('worker').tools.includes('state_assumption'), false);
});
