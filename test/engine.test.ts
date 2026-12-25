import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Status } from '../src/shared/types.ts';
import { openDb } from '../src/server/db.ts';
import { Engine } from '../src/server/engine.ts';
import { canMove } from '../src/server/status.ts';
import { writesInside } from '../src/server/worktrees.ts';
import { git, tempRepo } from '../spikes/shared.ts';
import { fakeAdapter } from './fake.ts';

const until = async (what: string, ok: () => unknown) => {
  for (let i = 0; i < 500; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`timed out waiting for ${what}`);
};

async function setup(o: { setupCommand?: string; sleep?: number } = {}) {
  const repo = realpathSync(tempRepo({ 'a.txt': 'a\n' }));
  const home = mkdtempSync(join(tmpdir(), 'orvyn-home-'));
  const db = openDb(join(home, 'orvyn.db'));
  const claude = fakeAdapter('claude'), codex = fakeAdapter('codex');
  const options = { db, home, adapters: { claude: claude.adapter, codex: codex.adapter }, sleep: o.sleep };
  const engine = new Engine(options);
  await engine.openProject(repo, o.setupCommand ?? '');
  const agent = async (id: string) => (await engine.state()).agents.find((a) => a.id === id)!;
  const create = (provider: 'claude' | 'codex' = 'claude', task = 'do it') => engine.createAgent({ provider, model: 'm', task });
  const status = (id: string, s: Status) => until(`${s}`, async () => (await agent(id)).status === s);
  const sent = (f: typeof claude, n = 1) => until('a delivery', () => f.opened.flatMap((x) => x.sent).length >= n);
  return { repo, home, engine, claude, codex, agent, create, status, sent, restart: () => new Engine(options) };
}

test('status changes follow the table exactly', () => {
  const all: Status[] = ['queued', 'running', 'waiting', 'completed', 'failed', 'canceled', 'disconnected', 'blocked'];
  const allowed = all.flatMap((a) => all.filter((b) => canMove(a, b)).map((b) => `${a}>${b}`));
  assert.deepEqual(allowed, [
    'queued>running', 'queued>waiting', 'queued>failed', 'queued>canceled', 'queued>disconnected',
    'running>waiting', 'running>completed', 'running>failed', 'running>canceled', 'running>disconnected',
    'waiting>queued', 'waiting>running', 'waiting>waiting', 'waiting>completed', 'waiting>failed', 'waiting>canceled', 'waiting>disconnected',
    'completed>queued', 'completed>waiting', 'completed>canceled', 'completed>blocked', 'failed>queued', 'failed>canceled', 'disconnected>queued', 'disconnected>canceled',
    'blocked>queued', 'blocked>completed', 'blocked>canceled',
  ]);
});

test('opening a folder by path alone keeps its saved commands', async () => {
  const t = await setup();
  await t.engine.openProject(t.repo, 'npm ci', 'npm test');
  await t.engine.openProject(t.repo);
  const { setupCommand, checkCommand } = (await t.engine.state()).project!;
  assert.deepEqual([setupCommand, checkCommand], ['npm ci', 'npm test']);
});

test('two agents get separate worktrees and a dirty checkout is untouched', async () => {
  const t = await setup();
  writeFileSync(join(t.repo, 'a.txt'), 'my unsaved edit\n');
  const [x, y] = [await t.create('claude'), await t.create('codex')];
  await t.sent(t.claude); await t.sent(t.codex);
  const [wx, wy] = [(await t.agent(x)).worktree!, (await t.agent(y)).worktree!];
  assert.notEqual(wx, wy);
  writeFileSync(join(wx, 'a.txt'), 'from claude\n');
  writeFileSync(join(wx, 'new.txt'), 'new\n');
  assert.equal(readFileSync(join(wy, 'a.txt'), 'utf8'), 'a\n');
  assert.equal(readFileSync(join(t.repo, 'a.txt'), 'utf8'), 'my unsaved edit\n');
  assert.equal(git(t.repo, 'status', '--porcelain').trim(), 'M a.txt');
  const diff = await t.engine.changes(x);
  assert.match(diff, /\+from claude/);
  assert.match(diff, /\+new/);
  assert.equal(git(wx, 'diff', '--cached', '--name-only'), '', 'looking at the diff changed the index');
  assert.equal(await t.engine.changes(y), '');
});

test('an approval applies to one request, once, and never after it expires', async () => {
  const t = await setup();
  const id = await t.create();
  await t.sent(t.claude);
  const { o } = t.claude.opened[0];
  const ask = (action: string) => o.onApproval({ kind: 'command', action, cwd: '/', reason: '' });
  const first = ask('touch one'), second = ask('touch two');
  const [a, b] = (await t.engine.state()).approvals;
  t.engine.decide(b.id, { allow: true });
  assert.deepEqual(await second, { allow: true });
  assert.equal((await t.agent(id)).status, 'waiting', 'the first request is still open');
  assert.throws(() => t.engine.decide(b.id, { allow: false }), /no longer open/);
  assert.throws(() => t.engine.decide('made-up', { allow: true }), /no longer open/);
  t.engine.decide(a.id, { allow: false });
  assert.equal((await first).allow, false);
  assert.equal((await t.agent(id)).status, 'running');
  const third = ask('touch three');
  const [c] = (await t.engine.state()).approvals;
  o.onEvent({ type: 'turn_ended', outcome: 'completed' });
  assert.equal((await third).allow, false);
  assert.throws(() => t.engine.decide(c.id, { allow: true }), /no longer open/);
});

test('messages to a busy agent arrive together after its turn', async () => {
  const t = await setup();
  const id = await t.create();
  await t.sent(t.claude);
  t.engine.message(id, 'one'); t.engine.message(id, 'two');
  const [s] = t.claude.opened;
  assert.deepEqual(s.sent, ['do it']);
  s.o.onEvent({ type: 'turn_ended', outcome: 'completed' });
  await t.sent(t.claude, 2);
  assert.deepEqual(s.sent, ['do it', 'one\n\ntwo']);
});

test('interrupt pauses, a message continues, usage adds up', async () => {
  const t = await setup();
  const id = await t.create();
  await t.sent(t.claude);
  const [s] = t.claude.opened;
  assert.equal((await t.agent(id)).usage, null);
  s.o.onEvent({ type: 'usage', usage: { input: 10, cached: 4, output: 1 } });
  await t.engine.interrupt(id);
  assert.equal((await t.agent(id)).status, 'waiting');
  await assert.rejects(t.engine.interrupt(id), /no turn/);
  t.engine.message(id, 'go on');
  await t.sent(t.claude, 2);
  s.o.onEvent({ type: 'usage', usage: { input: 5, cached: 0, output: 1 } });
  s.o.onEvent({ type: 'turn_ended', outcome: 'completed' });
  assert.deepEqual((await t.agent(id)).usage, { input: 15, cached: 4, output: 2 });
});

test('an agent that never ends its turn is paused until the user says go on', async () => {
  const t = await setup();
  const id = await t.create();
  await t.sent(t.claude);
  const [s] = t.claude.opened;
  const steps = (n: number) => { for (let i = 0; i < n; i++) for (const state of ['started', 'ok'] as const) s.o.onEvent({ type: 'tool', id: `${i}`, summary: 'Edit a.txt', state }); };
  steps(199);
  assert.deepEqual([s.interrupts, (await t.agent(id)).status], [0, 'running']);
  steps(1);
  const { status, activity } = await t.agent(id);
  assert.deepEqual([s.interrupts, status, activity], [1, 'waiting', 'Interrupted after 200 steps in one turn. Send a message to continue.']);
  t.engine.message(id, 'go on');
  await t.sent(t.claude, 2);
  steps(199);
  assert.deepEqual([s.interrupts, (await t.agent(id)).status], [1, 'running'], 'a new turn counts from zero');
});

test('an agent that repeats a failure is told once, then paused until the user writes', async () => {
  const t = await setup();
  const id = await t.create();
  await t.sent(t.claude);
  const [s] = t.claude.opened;
  const tool = (summary: string, state: 'ok' | 'failed') => { for (const now of ['started', state] as const) s.o.onEvent({ type: 'tool', id: 'x', summary, state: now, output: now === 'started' ? undefined : '1 failing' }); };
  for (let i = 0; i < 10; i++) { tool('$ npm test', 'failed'); tool('Edit a.txt', 'ok'); }
  for (let i = 0; i < 3; i++) tool('$ npm test', 'failed');
  assert.deepEqual([s.interrupts, (await t.agent(id)).status], [0, 'running'], 'editing in between is work');
  tool('$ npm test', 'failed');
  await t.sent(t.claude, 2);
  assert.equal(s.interrupts, 1);
  assert.match(s.sent[1], /you repeated "npm test" 4 times with the same result, and nothing changed in between/);
  assert.equal((await t.agent(id)).status, 'running', 'it goes on by itself');
  for (let i = 0; i < 4; i++) tool('$ npm test', 'failed');
  const { status, activity } = await t.agent(id);
  assert.deepEqual([s.interrupts, status, activity], [2, 'waiting', 'Interrupted after repeating "npm test" 4 times with the same result, also after a reminder. Send a message to continue.']);
  t.engine.message(id, 'use npm run check');
  await t.sent(t.claude, 3);
  assert.deepEqual(s.sent.slice(2), ['use npm run check']);
  for (let i = 0; i < 4; i++) tool('$ npm test', 'failed');
  await t.sent(t.claude, 4);
  assert.match(s.sent[3], /you repeated/, 'your message starts the count again');
});

test('an interrupt by the user stays a pause, also when Orvyn is about to send the agent on', async () => {
  const t = await setup();
  let end = () => {};
  const open = t.claude.adapter.open;
  t.claude.adapter.open = async (o) => ({ ...await open(o), interrupt: async () => { end = () => o.onEvent({ type: 'turn_ended', outcome: 'interrupted' }); } });
  const id = await t.create();
  await t.sent(t.claude);
  const [s] = t.claude.opened;
  for (let i = 0; i < 4; i++) s.o.onEvent({ type: 'tool', id: `${i}`, summary: '$ npm test', state: 'failed', output: 'no' });
  await t.engine.interrupt(id);
  end();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([(await t.agent(id)).status, (await t.agent(id)).activity, s.sent.length], ['waiting', 'Interrupted. Send a message to continue.', 1]);
});

test('interrupting while a request is open pauses the agent and closes the request', async () => {
  const t = await setup();
  const id = await t.create();
  await t.sent(t.claude);
  const { o } = t.claude.opened[0];
  const answer = o.onApproval({ kind: 'command', action: 'touch x', cwd: '/', reason: '' });
  await t.engine.interrupt(id);
  assert.equal((await answer).allow, false);
  const { agents: [a], approvals } = await t.engine.state();
  assert.deepEqual([a.status, a.activity, approvals], ['waiting', 'Interrupted. Send a message to continue.', []]);
  assert.equal((await o.onApproval({ kind: 'command', action: 'between turns', cwd: '/', reason: '' })).allow, false, 'nothing may ask outside a turn');
  assert.deepEqual((await t.engine.state()).approvals, []);
});

test('an idle agent sleeps: its program ends, and the next message goes on in the same conversation', async () => {
  const t = await setup({ sleep: 40 });
  const [id, busy] = [await t.create(), await t.create('codex')];
  await t.sent(t.claude); await t.sent(t.codex);
  const [first] = t.claude.opened, end = (s: typeof first) => s.o.onEvent({ type: 'turn_ended', outcome: 'completed' });
  end(first);
  t.engine.message(id, 'more'); // before it falls asleep
  await t.sent(t.claude, 2);
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual([first.closed, t.codex.opened[0].closed], [false, false], 'never during a turn');
  end(first);
  await until('it to sleep', () => first.closed);
  first.o.onEvent({ type: 'closed', reason: 'gone' }); // what its program says when it ends
  assert.equal((await t.agent(id)).status, 'completed', 'nothing to see for you');
  t.engine.message(id, 'and more');
  await t.sent(t.claude, 3);
  assert.deepEqual([t.claude.opened.length, t.claude.opened[1].o.resumeId, t.claude.opened[1].sent], [2, 'session-1', ['and more']]);

  const [other] = t.codex.opened;
  other.busy = true; // a command it started still runs
  end(other);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(other.closed, false);
  other.busy = false;
  await until('it to sleep too', () => other.closed);
  assert.equal((await t.agent(busy)).status, 'completed');
});

test('a restart mid-turn replays nothing and resumes the same session', async () => {
  const t = await setup();
  const id = await t.create();
  await t.sent(t.claude);
  t.engine.place(id, 700, 500);
  void t.claude.opened[0].o.onApproval({ kind: 'command', action: 'rm x', cwd: '/', reason: '' });
  const [open] = (await t.engine.state()).approvals;
  const next = t.restart();
  await new Promise((r) => setTimeout(r, 50));
  const state = await next.state();
  const [a] = state.agents;
  assert.deepEqual([a.id, a.status, a.x, a.y], [id, 'disconnected', 700, 500]);
  assert.deepEqual(state.approvals, []);
  assert.throws(() => next.decide(open.id, { allow: true }), /no longer open/);
  assert.equal(t.claude.opened.length, 1, 'nothing reopened by itself');
  next.message(id, 'continue');
  await t.sent(t.claude, 2);
  assert.equal(t.claude.opened[1].o.resumeId, 'session-1');
  assert.deepEqual(t.claude.opened[1].sent, ['continue'], 'the first task was not sent again');
});

test('a crash disconnects, and late events from a stopped agent are ignored', async () => {
  const t = await setup();
  const [x, y] = [await t.create('claude'), await t.create('codex')];
  await t.sent(t.claude); await t.sent(t.codex);
  t.claude.opened[0].o.onEvent({ type: 'closed', reason: 'It crashed.' });
  assert.equal((await t.agent(x)).status, 'disconnected');
  t.engine.stop(y);
  assert(t.codex.opened[0].closed);
  t.codex.opened[0].o.onEvent({ type: 'turn_ended', outcome: 'completed' });
  assert.equal((await t.codex.opened[0].o.onApproval({ kind: 'command', action: 'late', cwd: '/', reason: '' })).allow, false);
  assert.equal((await t.agent(y)).status, 'canceled');
  assert.throws(() => t.engine.message(y, 'hi'), /was stopped/);
});

test('stopping keeps a worktree with changes and removes an empty one', async () => {
  const t = await setup();
  const [x, y] = [await t.create('claude'), await t.create('codex')];
  await t.sent(t.claude); await t.sent(t.codex);
  const [wx, wy] = [(await t.agent(x)).worktree!, (await t.agent(y)).worktree!];
  writeFileSync(join(wx, 'work.txt'), 'keep me\n');
  t.engine.stop(x); t.engine.stop(y);
  await until('cleanup', () => !existsSync(wy));
  await until('the record', async () => (await t.agent(y)).worktree === null);
  assert(existsSync(join(wx, 'work.txt')));
  assert.equal(git(t.repo, 'branch', '--list', 'orvyn/*').trim().split('\n').length, 1);
});

test('submitting commits the work; submitting again replaces it', async () => {
  const t = await setup();
  const id = await t.create();
  await t.sent(t.claude);
  await assert.rejects(t.engine.submitChange(id, 'empty'), /nothing to submit/);
  const { worktree, base } = await t.agent(id);
  writeFileSync(join(worktree!, 'new.txt'), 'one\n');
  const first = await t.engine.submitChange(id, 'Add new.txt');
  assert.deepEqual([first.base, first.state, first.review], [base, 'submitted', 'none']);
  assert.equal(git(worktree!, 'show', `${first.head}:new.txt`), 'one\n');
  await assert.rejects(t.engine.submitChange(id, 'again'), /already submitted/);
  writeFileSync(join(worktree!, 'new.txt'), 'two\n');
  const second = await t.engine.submitChange(id, 'Fix new.txt');
  assert.equal(t.engine.change(first.id).state, 'replaced');
  assert.deepEqual((await t.engine.state()).changes, [second]);
  assert.equal(git(t.repo, 'status', '--porcelain'), '');
});

test('any number of agents run at once, each in its own worktree', async () => {
  const t = await setup();
  const ids = await Promise.all(Array.from({ length: 20 }, () => t.create()));
  await t.sent(t.claude, 20);
  const agents = await Promise.all(ids.map(t.agent));
  assert.deepEqual([...new Set(agents.map((a) => a.status))], ['running']);
  assert.equal(new Set(agents.map((a) => a.worktree)).size, 20);
});

test('the setup command runs in the worktree; a failing or stopped one leaves nothing behind', async () => {
  const good = await setup({ setupCommand: 'pwd > made.txt' });
  const id = await good.create();
  await good.sent(good.claude);
  assert(existsSync(join((await good.agent(id)).worktree!, 'made.txt')));
  assert(!existsSync(join(good.repo, 'made.txt')));

  const bad = await setup({ setupCommand: 'echo no such tool >&2; exit 3' });
  const failed = await bad.create();
  await bad.status(failed, 'failed');
  assert.match((await bad.agent(failed)).activity, /Setup command failed \(3\): no such tool/);
  assert.equal(git(bad.repo, 'branch', '--list', 'orvyn/*'), '');

  const slow = await setup({ setupCommand: 'sleep 30' });
  const stopped = await slow.create();
  await until('setup', async () => (await slow.agent(stopped)).activity.startsWith('Setting up'));
  slow.engine.stop(stopped);
  await until('cleanup', () => git(slow.repo, 'branch', '--list', 'orvyn/*') === '');
  assert.equal(slow.claude.opened.length, 0);
});

test('keys are hidden from the log', async () => {
  const t = await setup();
  const id = await t.create();
  await t.sent(t.claude);
  t.claude.opened[0].o.onEvent({ type: 'text', text: `found ${'sk-ant-'}${'x'.repeat(30)} here` });
  assert.equal(t.engine.history(id).at(-1)!.data.text, 'found [hidden key] here');
});

test('writes cannot leave the worktree', () => {
  const root = mkdtempSync(join(tmpdir(), 'orvyn-root-')), outside = mkdtempSync(join(tmpdir(), 'orvyn-out-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/a.ts'), '');
  symlinkSync(outside, join(root, 'link'));
  symlinkSync(join(outside, 'missing'), join(root, 'dangling'));
  for (const ok of ['src/a.ts', 'src/new/deep/b.ts', join(root, 'c.ts'), 'src/../d.ts', '..odd-name', '.github/x.yml']) assert(writesInside(root, ok), ok);
  for (const no of ['', '.', '..', '../x', '/etc/hosts', 'src/../../x', 'link/x', 'link', 'dangling', '.git', '.git/config', '.GIT/config', `${root}-sibling/x`]) assert(!writesInside(root, no), no);
});

test('an agent can be renamed, to a name no other agent has', async () => {
  const { engine, create } = await setup();
  const first = await create(), second = await create('codex');
  engine.setName(first, '  Claude   2 ');
  assert.equal(engine.agent(first).name, 'Claude 2');
  assert.throws(() => engine.setName(second, 'claude 2'), /already taken/);
  assert.throws(() => engine.setName(second, 'orvyn'), /already taken/);
  assert.throws(() => engine.setName(second, '   '), /1 to 40/);
  assert.equal(engine.agent(await create()).name, 'Claude 3', 'a new agent does not take a name you gave away');
});
