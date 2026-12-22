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
  return { engine, queue, start, worker, reach, details, landed, sent, finish, repo, home };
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

test('data from before the merge queue still opens', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'orvyn-old-')), 'orvyn.db');
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE changes (id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, summary TEXT NOT NULL, base TEXT NOT NULL, head TEXT NOT NULL, state TEXT NOT NULL, review TEXT NOT NULL)');
  old.close();
  openDb(file).prepare('SELECT detail, at FROM changes').all();
});
