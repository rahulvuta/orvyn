import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Change } from '../src/shared/types.ts';
import { openDb } from '../src/server/db.ts';
import { Engine } from '../src/server/engine.ts';
import { Queue } from '../src/server/queue.ts';
import { git, tempRepo } from '../spikes/shared.ts';
import { DatabaseSync } from 'node:sqlite';
import { fakeAdapter } from './fake.ts';

const demo = join(import.meta.dirname, '../demo');
const until = async (what: string, ok: () => unknown) => {
  for (let i = 0; i < 1500; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`timed out waiting for ${what}`);
};

async function setup(repo: string, checkCommand: string) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-home-')));
  const db = openDb(join(home, 'orvyn.db'));
  const fakes = { claude: fakeAdapter('claude'), codex: fakeAdapter('codex') };
  const start = () => {
    const engine = new Engine({ db, home, adapters: { claude: fakes.claude.adapter, codex: fakes.codex.adapter } });
    return { engine, queue: new Queue({ engine, db, home }) };
  };
  const { engine, queue } = start();
  await engine.openProject(repo, '', checkCommand);
  const sent = (id: string) => [...fakes.claude.opened, ...fakes.codex.opened].filter((o) => o.o.cwd === engine.agent(id).worktree).flatMap((o) => o.sent);
  const finish = (id: string) => [...fakes.claude.opened, ...fakes.codex.opened].findLast((o) => o.o.cwd === engine.agent(id).worktree)!.o.onEvent({ type: 'turn_ended', outcome: 'completed' });
  /** An agent that has done its work and is idle. */
  const worker = async (provider: 'claude' | 'codex', work: (dir: string) => void) => {
    const id = await engine.createAgent({ provider, model: 'm', task: 'work' });
    await until('the first turn', () => engine.agent(id).worktree && sent(id).length);
    work(engine.agent(id).worktree!);
    finish(id);
    return id;
  };
  const reach = (c: Change, state: Change['state']) => until(`#${c.id} to be ${state}, it is ${engine.change(c.id).state}`, () => engine.change(c.id).state === state);
  const details = async (id: number) => await queue.routes('GET', ['changes', String(id)], {}) as any;
  const landed = () => git(repo, 'rev-parse', 'orvyn/integration').trim();
  return { db, engine, queue, start, worker, reach, details, landed, sent, finish, repo, home };
}

const newShop = () => {
  const path = join(realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-shop-'))), 'shop');
  execFileSync(join(demo, 'new-shop.sh'), [path]);
  return path;
};
const patch = (name: string) => (dir: string) => { git(dir, 'apply', join(demo, `patches/${name}.patch`)); };
const write = (name: string, body: string) => (dir: string) => writeFileSync(join(dir, name), body);

test('the demo: two good changes are blocked together, and the fix lands', async () => {
  const repo = newShop();
  writeFileSync(join(repo, 'README.md'), 'my unsaved note\n');
  const main = git(repo, 'rev-parse', 'main');
  const t = await setup(repo, 'env -u NODE_TEST_CONTEXT npm test');
  const [a, b] = [await t.worker('claude', patch('cents')), await t.worker('codex', patch('shipping'))];
  const cents = await t.engine.submitChange(a, 'Use whole cents');
  const shipping = await t.engine.submitChange(b, 'Free shipping from $50');
  await t.reach(cents, 'awaiting');
  assert.equal(t.engine.change(shipping.id).state, 'submitted', 'the next change waits for the first');
  assert.equal(git(repo, 'branch', '--list', 'orvyn/integration'), '', 'nothing lands without the user');
  await assert.rejects(t.queue.land(shipping.id), /not ready/);

  await t.queue.land(cents.id);
  await t.reach(shipping, 'blocked');
  const { validation: v } = await t.details(shipping.id);
  assert.deepEqual([v.conflicts, v.before.code, v.alone.code, v.together.code], [[], 0, 0, 1]);
  assert.match(v.together.output, /a \$20 cart pays for shipping/);
  assert.equal(t.engine.change(shipping.id).detail, 'Passes by itself, fails with the landed code');

  await until('the evidence', () => t.sent(b).length === 2);
  assert.match(t.sent(b)[1], /blocked and did not land/);
  assert.match(t.sent(b)[1], /a \$20 cart pays for shipping/);
  const dir = t.engine.agent(b).worktree!;
  assert.match(readFileSync(join(dir, 'src/cart.ts'), 'utf8'), /whole cents/, 'the agent has the landed code to fix against');
  assert.doesNotMatch(await t.engine.changes(b), /whole cents/, 'landed code is not shown as its own change');

  const file = join(dir, 'src/shipping.ts');
  writeFileSync(file, readFileSync(file, 'utf8').replace('>= 50', '>= 5000'));
  t.finish(b);
  const fixed = await t.engine.submitChange(b, 'Free shipping from $50, in cents');
  assert.equal(t.engine.change(shipping.id).state, 'replaced');
  await t.reach(fixed, 'awaiting');
  await t.queue.land(fixed.id);
  assert.match(git(repo, 'show', `${t.landed()}:src/shipping.ts`), /5000/);
  assert.equal(git(repo, 'rev-parse', 'main'), main);
  assert.equal(git(repo, 'symbolic-ref', '--short', 'HEAD').trim(), 'main');
  assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), 'my unsaved note\n');
  assert.equal(git(repo, 'status', '--porcelain').trim(), 'M README.md');
});

test('work submitted before there is a check command waits, then starts when one is set', async () => {
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), '');
  const c = await t.engine.submitChange(await t.worker('claude', write('b.txt', '')), 'b');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(t.engine.change(c.id).state, 'submitted');
  await t.engine.openProject(t.repo, '', 'true');
  await t.reach(c, 'awaiting');
});

test('a text conflict is blocked, sent with markers, and markers cannot be submitted', async () => {
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), 'true');
  const [a, b] = [await t.worker('claude', write('a.txt', 'claude\n')), await t.worker('codex', write('a.txt', 'codex\n'))];
  const one = await t.engine.submitChange(a, 'one'), two = await t.engine.submitChange(b, 'two');
  await t.reach(one, 'awaiting');
  await t.queue.land(one.id);
  await t.reach(two, 'blocked');
  assert.deepEqual((await t.details(two.id)).validation.conflicts, ['a.txt']);
  await until('the evidence', () => t.sent(b).length === 2);
  const file = join(t.engine.agent(b).worktree!, 'a.txt');
  assert.match(readFileSync(file, 'utf8'), /<<<<<<< /);
  t.finish(b);
  await assert.rejects(t.engine.submitChange(b, 'oops'), /conflict markers first: a\.txt/);
  writeFileSync(file, 'claude and codex\n');
  const fixed = await t.engine.submitChange(b, 'both');
  await t.reach(fixed, 'awaiting');
  await t.queue.land(fixed.id);
  assert.equal(git(t.repo, 'show', 'orvyn/integration:a.txt'), 'claude and codex\n');
});

test('a conflict that an agent resolves by keeping its own version is over', async () => {
  const t = await setup(tempRepo({ 'a.txt': 'one\n' }), 'true');
  const a = await t.worker('claude', write('a.txt', 'two\n')), b = await t.worker('codex', write('a.txt', 'three\n'));
  const first = await t.engine.submitChange(a, 'two');
  await t.reach(first, 'awaiting');
  await t.queue.land(first.id);
  await t.reach(await t.engine.submitChange(b, 'three'), 'blocked');
  await until('the conflict in its worktree', () => readFileSync(join(t.engine.agent(b).worktree!, 'a.txt'), 'utf8').includes('<<<<<<<') && t.sent(b).length === 2);
  write('a.txt', 'three\n')(t.engine.agent(b).worktree!);
  const fixed = await t.engine.submitChange(b, 'three after all');
  await until('a verdict', () => ['awaiting', 'blocked'].includes(t.engine.change(fixed.id).state));
  assert.equal(t.engine.change(fixed.id).detail, 'Passed together with the landed code');
  await t.queue.land(fixed.id);
  assert.equal(git(t.repo, 'show', 'orvyn/integration:a.txt'), 'three\n');
});

test('a failure that was already there is not blamed on the change', async () => {
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), 'test -f needed.txt');
  const a = await t.worker('claude', write('b.txt', 'b\n'));
  const change = await t.engine.submitChange(a, 'unrelated');
  await t.reach(change, 'blocked');
  assert.match(t.engine.change(change.id).detail, /already fails without this change/);
  assert.equal(t.sent(a).length, 1, 'the agent is not asked to fix it');
  // A change that repairs it can still land.
  const b = await t.worker('codex', write('needed.txt', ''));
  const repair = await t.engine.submitChange(b, 'repair');
  await t.reach(repair, 'awaiting');
});

test('if the user commits meanwhile, the change is tested again before it lands', async () => {
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), '! test -f forbidden.txt');
  const a = await t.worker('claude', write('b.txt', 'b\n'));
  const change = await t.engine.submitChange(a, 'b');
  await t.reach(change, 'awaiting');
  writeFileSync(join(t.repo, 'forbidden.txt'), '');
  git(t.repo, 'add', '.'); git(t.repo, 'commit', '-qm', 'mine');
  await t.queue.land(change.id);
  await t.reach(change, 'blocked');
  assert.equal(git(t.repo, 'branch', '--list', 'orvyn/integration'), '');
});

test('canceling stops the running check, and the line moves on', async () => {
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), 'if test -f slow.txt; then touch started.txt; sleep 30; fi');
  const [a, b] = [await t.worker('claude', write('slow.txt', '')), await t.worker('codex', write('b.txt', ''))];
  const slow = await t.engine.submitChange(a, 'slow'), next = await t.engine.submitChange(b, 'next');
  const place = () => git(t.repo, 'worktree', 'list').split('\n').find((l) => l.includes('integration-'))?.split(' ')[0];
  await until('the check to run', () => place() && existsSync(join(place()!, 'started.txt')));
  const at = Date.now();
  await t.queue.cancel(slow.id);
  await t.reach(next, 'awaiting');
  assert(Date.now() - at < 5000);
  assert.equal(t.engine.change(slow.id).state, 'canceled');
  await assert.rejects(t.queue.cancel(slow.id), /no longer in the queue/);
});

test('closing during a check starts that check again, and a change waiting for approval still waits', async () => {
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), 'sleep 0.5');
  const a = await t.worker('claude', write('b.txt', ''));
  const change = await t.engine.submitChange(a, 'b');
  await until('the check', () => t.engine.change(change.id).detail.startsWith('Testing together'));
  await t.queue.close();
  assert.equal(t.engine.change(change.id).state, 'validating', 'nothing recorded it as finished');
  const next = t.start();
  await until('the second try', () => next.engine.change(change.id).state === 'awaiting');
  await next.queue.close();
  const last = t.start();
  assert.equal(last.engine.change(change.id).state, 'awaiting');
  await last.queue.land(change.id);
  assert(git(t.repo, 'show', '--stat', '--format=%s', '-m', '--first-parent', 'orvyn/integration').includes('b.txt'));
});

test('a change waits for its review, and landing refuses to move a branch the user has open', async () => {
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), 'true');
  const a = await t.worker('claude', write('b.txt', ''));
  const c = await t.engine.submitChange(a, 'b');
  await t.reach(c, 'awaiting');
  t.engine.setChange(c.id, { state: 'submitted', review: 'pending' });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(t.engine.change(c.id).state, 'submitted');
  t.engine.setChange(c.id, { review: 'approved' });
  await t.reach(c, 'awaiting');
  await t.queue.land(c.id);
  git(t.repo, 'switch', '-q', 'orvyn/integration');
  const d = await t.engine.submitChange(await t.worker('codex', write('c.txt', '')), 'c');
  await t.reach(d, 'awaiting');
  await assert.rejects(t.queue.land(d.id), /checked out in/);
  assert.equal(t.engine.change(d.id).state, 'awaiting');
});

test('after repeated failures the user decides', async () => {
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), '! test -f bad.txt');
  const a = await t.worker('claude', write('bad.txt', '0'));
  for (const round of [1, 2, 3]) {
    const c = await t.engine.submitChange(a, `try ${round}`);
    await t.reach(c, 'blocked');
    await new Promise((r) => setTimeout(r, 150));
    if (round === 3) break;
    await until('the evidence', () => t.sent(a).length === round + 1);
    write('bad.txt', String(round))(t.engine.agent(a).worktree!);
    t.finish(a);
  }
  assert.equal(t.sent(a).length, 3, 'the third failure was not sent by itself');
});

test('a failure is not remembered: the landed code is tested again next time', async () => {
  const flag = join(realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-flag-'))), 'up');
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), `test -f '${flag}' && ! test -f bad.txt`);
  const a = await t.worker('claude', write('bad.txt', ''));
  const first = await t.engine.submitChange(a, 'bad');
  await t.reach(first, 'blocked');
  assert.match(t.engine.change(first.id).detail, /already fails without this change/);
  writeFileSync(flag, '');
  const second = await t.engine.submitChange(a, 'bad again');
  await t.reach(second, 'blocked');
  assert.equal(t.engine.change(second.id).detail, 'This change fails by itself');
});

test('replacing work before it was tested does not use up the automatic rounds', async () => {
  const t = await setup(realpathSync(tempRepo({ 'a.txt': 'a\n' })), '');
  const a = await t.worker('claude', write('bad.txt', '0'));
  for (const n of [1, 2, 3]) { write('bad.txt', String(n))(t.engine.agent(a).worktree!); await t.engine.submitChange(a, `try ${n}`); }
  await t.engine.openProject(t.repo, '', '! test -f bad.txt');
  await until('the evidence', () => t.sent(a).length === 2);
});

/** A repository whose three tests run at different times. `log` tells which command ran, and how often. */
async function tested(files: Record<string, string>, check = 'env -u NODE_TEST_CONTEXT npm test') {
  const log = join(realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-log-'))), 'log');
  const body = (name: string, code: string) => `import { appendFileSync } from 'node:fs';\nimport assert from 'node:assert';\nimport { test } from 'node:test';\nimport { value } from './value.mjs';\nappendFileSync('${log}', '${name} ');\ntest('${name}', () => { ${code} });\n`;
  const t = await setup(realpathSync(tempRepo({
    'package.json': JSON.stringify({ scripts: { test: "node --test '*.test.mjs'" } }), 'value.mjs': 'export const value = 1;\n', 'needed.mjs': 'export const ok = true;\n',
    'a b.test.mjs': body('a', 'assert.equal(value, 1)'), 'c.test.mjs': body('c', 'assert(value)'), 'd.test.mjs': body('d', 'assert(value)'), ...Object.fromEntries(Object.entries(files).map(([f, code]) => [f, f.endsWith('.test.mjs') ? body(f[0], code) : code])),
  })), check);
  t.queue.affected = async () => ['a b.test.mjs', 'gone.test.mjs'];
  const run = async (work: (dir: string) => void, state: Change['state']) => {
    writeFileSync(log, '');
    const agent = await t.worker('claude', work), change = await t.engine.submitChange(agent, 'work');
    await t.reach(change, state);
    const { validation } = await t.details(change.id), ran = readFileSync(log, 'utf8').trim().split(' ').sort().join('');
    return { agent, change, v: validation, ran, why: t.engine.change(change.id).detail };
  };
  return { ...t, run, stored: () => (t.db.prepare("SELECT data ->> 'command' AS c FROM checks").all() as { c: string }[]).map((r) => r.c) };
}
const EARLY = "env -u NODE_TEST_CONTEXT node --test 'a b.test.mjs'";

test('an affected test that fails blocks the change before the whole check runs', async () => {
  const t = await tested({});
  const { agent, v, ran, why } = await t.run(write('value.mjs', 'export const value = 2;\n'), 'blocked');
  assert.equal(ran, 'aaa', 'together and each side, and nothing else');
  assert.deepEqual([v.early, v.together.command, v.together.code, v.before.code, v.alone.code, why], [true, EARLY, 1, 0, 1, 'This change fails by itself']);
  assert.deepEqual(t.stored(), [], 'no part of a check counts as a check');
  await until('the evidence', () => t.sent(agent).length === 2);
  assert.match(t.sent(agent)[1], /`env -u NODE_TEST_CONTEXT node --test 'a b\.test\.mjs'` fails with exit code 1\..* The full check, `env -u NODE_TEST_CONTEXT npm test`, has not run on it yet\./);
});

test('affected tests that pass land nothing: the whole check still decides', async () => {
  const good = await tested({});
  const { v, ran } = await good.run(write('value.mjs', 'export const value = 1; // same\n'), 'awaiting');
  assert.deepEqual([v.early, v.together.command, good.stored()], [undefined, 'env -u NODE_TEST_CONTEXT npm test', ['env -u NODE_TEST_CONTEXT npm test']]);
  assert.match(ran, /^aa+c+d+$/);
  const set = await tested({}), setupLog = join(realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-setup-'))), 'log');
  await set.engine.openProject(set.repo, `echo s >> '${setupLog}'`, 'env -u NODE_TEST_CONTEXT npm test');
  assert.match((await set.run(write('value.mjs', 'export const value = 1; // same\n'), 'awaiting')).ran, /^aa+c+d+$/);
  assert.equal(readFileSync(setupLog, 'utf8'), 's\ns\n', 'once for the agent and once for both runs');
  assert.deepEqual(set.db.prepare('SELECT command FROM checks').all().map((r: any) => r.command), [`echo s >> '${setupLog}'\nenv -u NODE_TEST_CONTEXT npm test`]);
  const bad = await tested({ 'c.test.mjs': 'assert(value !== 1.5)', 'a b.test.mjs': 'assert(value < 2)' });
  const b = await bad.run(write('value.mjs', 'export const value = 1.5;\n'), 'blocked');
  assert.deepEqual([b.v.early, b.v.together.command, b.v.before.code, b.v.alone.code, bad.stored()], [undefined, 'env -u NODE_TEST_CONTEXT npm test', 0, 1, ['env -u NODE_TEST_CONTEXT npm test']], 'only the landed code passed');
});

test('an affected test that fails without the change, or only once, is not blamed on it', async () => {
  const old = await tested({ 'a b.test.mjs': 'assert.equal(value, 7)' });
  const { v, why } = await old.run(write('value.mjs', 'export const value = 3;\n'), 'blocked');
  assert.deepEqual([v.early, v.together.command, why], [undefined, 'env -u NODE_TEST_CONTEXT npm test', 'The landed code already fails without this change']);
  const flag = join(realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-flag-'))), 'failed');
  const flaky = await tested({ 'a b.test.mjs': `if (value === 3 && !existsSync('${flag}')) { writeFileSync('${flag}', ''); assert.fail('once'); }` .replace(/^/, "const { existsSync, writeFileSync } = process.getBuiltinModule('node:fs'); ") });
  const f = await flaky.run(write('value.mjs', 'export const value = 3;\n'), 'awaiting');
  assert.equal(f.v.together.command, 'env -u NODE_TEST_CONTEXT npm test');
});

test('with a command it does not know, a failure it cannot read or a quick check, only the whole check counts', async () => {
  const other = await tested({}, 'env -u NODE_TEST_CONTEXT npm test; true');
  const o = await other.run(write('value.mjs', 'export const value = 3;\n'), 'awaiting');
  assert.deepEqual([o.v.early, o.v.together.command], [undefined, 'env -u NODE_TEST_CONTEXT npm test; true']);
  const t = await tested({});
  const first = await t.run(write('value.mjs', 'export const value = 3;\n'), 'blocked');
  assert.equal(first.v.early, true);
  // No test ran, so the short run says nothing that can be read.
  const broken = await t.run(write('value.mjs', 'export const value = ;\n'), 'blocked');
  assert.deepEqual([broken.v.early, broken.v.together.command], [undefined, 'env -u NODE_TEST_CONTEXT npm test']);
  const later = await t.run(write('value.mjs', 'export const value = 4;\n'), 'blocked');
  assert.deepEqual([later.v.early, later.v.together.command], [undefined, 'env -u NODE_TEST_CONTEXT npm test'], 'the check is known to be quick now');
});

test('data from before the merge queue still opens', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'orvyn-old-')), 'orvyn.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, summary TEXT NOT NULL, base TEXT NOT NULL, head TEXT NOT NULL, state TEXT NOT NULL, review TEXT NOT NULL)');
  old.close();
  openDb(file).prepare('SELECT detail, at FROM changes').all();
});
