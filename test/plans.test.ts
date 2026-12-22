import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_TASKS, overlaps, problems, steps, type Plan, type TaskSpec, type Ties } from '../src/shared/plan.ts';
import { UserError } from '../src/server/engine.ts';
import { Roles } from '../src/server/roles.ts';
import { git } from '../spikes/shared.ts';
import { settle, setup, until } from './service.ts';

const task = (id: string, more: Partial<TaskSpec> = {}): TaskSpec => ({ id, title: `Do ${id}`, instructions: `Work on ${id}`, role: 'Worker', provider: 'claude', dependsOn: [], files: [`${id}.ts`], acceptance: [`${id} works`], tests: '', ...more });
const plan = (...tasks: TaskSpec[]) => ({ goal: 'A better shop', risks: [], tasks });

async function service() {
  const t = await setup({ check: 'true' });
  const plans = t.team.routes.at(-1)!;
  const post = (path: string, body: object = {}) => plans('POST', ['plans', ...path.split('/').filter(Boolean)], body);
  const now = (id = 1) => t.engine.plans().find((p) => p.id === id)!;
  const of = (id: string, n = 1) => now(n).tasks.find((x) => x.id === id)!;
  const started = async (id: string, n = 1) => { await until(`an agent for ${id}`, () => of(id, n).agentId); const a = of(id, n).agentId!; await until('its first message', () => t.sent(a).length); return a; };
  /** The agent hands in its work, ends its turn, and the user lands it. */
  const land = async (agent: string, file: string) => {
    t.write(agent, 'new\n', file);
    assert.ok((await t.call(agent, 'submit_change', { summary: `Add ${file}` })).ok);
    t.finish(agent);
    await until('ready to land', async () => (await t.change()).state === 'awaiting');
    await t.queue.land((await t.change()).id);
  };
  /** A manager proposes it and ends its turn. */
  const manager = async (p: object) => {
    const id = await t.add('claude', 'project-manager');
    const r = await t.call(id, 'propose_plan', p);
    assert.ok(r.ok, r.text);
    t.finish(id);
    await t.status(id, 'waiting');
    return id;
  };
  return { ...t, post, now, of, started, land, manager };
}

test('a plan that cannot run is refused with reasons its author can act on', () => {
  const why = (...tasks: TaskSpec[]) => problems(plan(...tasks), ['Worker']).join('\n');
  assert.equal(why(task('a'), task('b', { dependsOn: ['a'] })), '');
  assert.match(why(task('a', { dependsOn: ['c'] }), task('b', { dependsOn: ['a'] }), task('c', { dependsOn: ['b'] }), task('d')), /none could start: a, b, c\./);
  assert.match(why(task('a', { dependsOn: ['a'] })), /none could start: a/);
  assert.match(why(...Array.from({ length: MAX_TASKS + 1 }, (_, i) => task(`t${i}`))), /has 9 tasks. The most is 8/);
  assert.match(why(task('a', { role: 'Wizard' })), /role "Wizard", which does not exist. The roles are: Worker/);
  assert.match(why(task('a', { dependsOn: ['x'] })), /"x", which is not in the plan/);
  assert.match(why(task('a'), task('a')), /Two tasks have the id "a"/);
  assert.match(why(task('a', { acceptance: [' '] })), /does not say when it is done/);
  assert.match(why(), /no tasks/);
});

test('only tasks that can run at the same time are warned about shared files', () => {
  const a = task('a', { files: ['src/'] }), b = task('b', { files: ['./src/cart.ts'] });
  assert.deepEqual(overlaps([a, b]), [{ a: 'a', b: 'b', why: 'both name src/' }]);
  assert.deepEqual(overlaps([a, { ...b, dependsOn: ['a'] }]), []);
  assert.deepEqual(overlaps([a, task('m', { dependsOn: ['a'] }), { ...b, dependsOn: ['m'] }]), []);
  assert.deepEqual(overlaps([a, task('c', { files: ['src2/x.ts'] })]), []);
});

test('tasks whose files use each other are named to the manager and to you, unless one already waits', async () => {
  const t = await setup({ shop: true });
  await until('the graph', () => t.graph.status().state === 'ready');
  const post = t.team.routes.at(-1)!;
  const tasks = [
    task('cents', { files: ['./src/cart.ts'] }), task('pay', { files: ['src/checkout.ts', 'src/shipping.ts'] }),
    task('names', { files: ['src/catalog.ts'], dependsOn: ['cents'] }), task('docs', { files: [] }), task('readme', { files: ['README.md'] }),
  ];
  const linked = await post('POST', ['plans', 'ties'], { tasks }) as Ties;
  assert.deepEqual(linked, {
    problem: '',
    ties: [{ a: 'names', b: 'cents', why: 'src/cart.ts uses findProduct, Product in src/catalog.ts' }, { a: 'cents', b: 'pay', why: 'src/checkout.ts uses cartTotal, Line in src/cart.ts' }],
    unknown: [{ id: 'pay', files: ['src/shipping.ts'] }, { id: 'docs', files: [] }, { id: 'readme', files: ['README.md'] }],
  });
  assert.deepEqual(overlaps(tasks, linked.ties).map((o) => [o.a, o.b]), [['cents', 'pay']], 'names waits for cents already');
  assert.deepEqual(steps(tasks).map((s) => s.map((x) => x.id)), [['cents', 'pay', 'docs', 'readme'], ['names']]);
  // A folder stands for what is in it, and a name that only looks the same does not count.
  assert.deepEqual((await post('POST', ['plans', 'ties'], { tasks: [{ id: 'a', files: ['test'] }, { id: 'b', files: ['src/checkout.ts'] }, { id: 'c', files: ['src/cat'] }] }) as Ties), {
    problem: '', ties: [{ a: 'b', b: 'a', why: 'test/checkout.test.ts uses checkout in src/checkout.ts' }], unknown: [{ id: 'c', files: ['src/cat'] }],
  });

  const boss = await t.add('claude', 'project-manager');
  const said = await t.call(boss, 'propose_plan', plan(...tasks));
  assert.match(said.text, /Plan 1 is with the user[^]*start: cents and pay and docs and readme, then names\.[^]*- cents and pay: src\/checkout\.ts uses cartTotal, Line[^]*cannot tell for[^]*- docs: it names no files/);
  assert.deepEqual(t.engine.plans()[0].tasks.map((x) => x.dependsOn), tasks.map((x) => x.dependsOn), 'the plan stays as proposed');
  const ordered = await t.call(boss, 'propose_plan', plan(tasks[0], { ...tasks[1], dependsOn: ['cents'] }));
  assert.match(ordered.text, /found no connected code/);
});

test('without a graph the plan stands and says that Orvyn cannot tell', async () => {
  const t = await setup();
  await until('the graph', () => t.graph.status().state !== 'indexing');
  t.graph.ties = () => { throw new UserError('Not yet.'); };
  const boss = await t.add('claude', 'project-manager');
  const said = await t.call(boss, 'propose_plan', plan(task('a'), task('b')));
  assert.ok(said.ok);
  assert.match(said.text, /cannot tell which tasks touch connected code\. Not yet\./);
});

test('nothing starts before approval, and then a result reaches the parent without waking it', async () => {
  const t = await service();
  const boss = await t.add('claude', 'project-manager');
  const refused = await t.call(boss, 'propose_plan', plan(task('a', { dependsOn: ['b'] }), task('b', { dependsOn: ['a'] })));
  assert.equal(refused.ok, false);
  assert.match(refused.text, /none could start: a, b/);
  assert.equal(t.engine.plans().length, 0);

  assert.ok((await t.call(boss, 'propose_plan', plan(task('a')))).ok);
  assert.ok((await t.call(boss, 'propose_plan', plan(task('a'), task('b'), task('c', { dependsOn: ['a', 'b'] })))).ok);
  assert.deepEqual(t.engine.plans().map((p) => p.id), [2], 'the second replaces the first');
  t.finish(boss);
  await t.status(boss, 'waiting');
  await settle();
  assert.equal(t.engine.agents().length, 1);
  await assert.rejects(t.post('1/approve', t.now(2)), /was replaced/);

  // What you approve is what you see, with your edits.
  await t.post('2/approve', { ...t.now(2), tasks: t.now(2).tasks.map((x) => (x.id === 'b' ? { ...x, title: 'Your title' } : x)) });
  assert.equal(t.engine.agent(boss).activity, 'Waiting for its team');
  const [a, b] = [await t.started('a', 2), await t.started('b', 2)];
  assert.match(t.sent(b)[0], /A better shop[\s\S]*Your title[\s\S]*Files: b\.ts[\s\S]*b works/);
  assert.equal(t.of('c', 2).state, 'planned');
  await assert.rejects(t.post('2/approve', t.now(2)), /already approved/);

  await t.land(a, 'a.new');
  await until('a is done', () => t.of('a', 2).state === 'done');
  await settle();
  assert.equal(t.of('c', 2).state, 'planned', 'it still waits for b');
  assert.equal(t.sent(boss).length, 1, 'the parent is not woken for a step');
  await t.land(b, 'b.new');
  const c = await t.started('c', 2);
  assert.ok([a, b].includes(c), 'an idle agent that did a dependency goes on');
  await until('its second task', () => t.sent(c).at(-1)!.includes('Do c'));
  assert.match(t.sent(c).at(-1)!, /"Do a" is finished/);
  assert.equal((git(t.engine.agent(c).worktree!, 'ls-files', '*.new')).trim(), 'a.new\nb.new');

  await t.land(c, 'c.new');
  await until('the report', () => t.sent(boss).length === 2);
  assert.match(t.sent(boss)[1], /"Do a" is done[\s\S]*checks: Add a\.new[\s\S]*"Your title" is done[\s\S]*"Do c" is done[\s\S]*Every task of your plan is done/);
  assert.equal(t.now(2).state, 'done');
  t.finish(boss);
  await t.status(boss, 'completed');
});

test('what an agent may do comes from the role you approved, not from the plan', async () => {
  const t = await service();
  await t.manager(plan({ ...task('look', { role: 'Reviewer' }), access: 'write', tools: ['submit_change'] } as TaskSpec, task('work', { dependsOn: ['look'] })));
  const worker = t.team.roles.current('worker');
  await t.post('1/approve', t.now());
  t.team.roles.save({ ...worker, instructions: 'Changed after approval' }, 'worker');
  const look = await t.started('look');
  assert.equal(t.session(look).o.access, 'read');
  assert.equal(t.session(look).o.mcp!.tools.includes('submit_change'), false);
  assert.equal((await t.call(look, 'propose_plan', plan(task('x')))).ok, false, 'it cannot start a team of its own');
  // A read-only task is done when its agent has answered.
  t.session(look).o.onEvent({ type: 'text', text: 'All clear in cart.ts' });
  t.finish(look);
  const work = await t.started('work');
  assert.match(t.sent(work)[0], /All clear in cart\.ts/);
  assert.equal(t.engine.agent(work).roleVersion, worker.version);
});

test('canceling a plan stops everyone still working for it and keeps what is finished', async () => {
  const t = await service();
  const boss = await t.manager(plan(task('a'), task('lead', { role: 'Feature Lead' }), task('later', { dependsOn: ['lead'] })));
  await t.post('1/approve', t.now());
  const [a, lead] = [await t.started('a'), await t.started('lead')];
  await t.land(a, 'a.new');
  assert.ok((await t.call(lead, 'propose_plan', plan(task('part')))).ok);
  t.finish(lead);
  await t.status(lead, 'waiting');
  await t.post('2/approve', t.now(2));
  const part = await t.started('part', 2);
  await t.post('1/cancel');
  assert.deepEqual([lead, part].map((id) => t.engine.agent(id).status), ['canceled', 'canceled']);
  assert.deepEqual(t.now().tasks.map((x) => x.state), ['done', 'canceled', 'canceled']);
  assert.equal(t.now(2).state, 'canceled');
  t.engine.message(boss, 'What is left?');
  await t.heard(boss, 2);
  assert.match(t.sent(boss)[1], /Finished and kept: Do a\. Not finished: Do lead, Do later\./);
  await settle();
  assert.equal(t.engine.agents().filter((x) => x.id !== boss && ['queued', 'running', 'waiting'].includes(x.status)).length, 0);

  // Stopping the parent itself does the same.
  const again = await t.call(boss, 'propose_plan', plan(task('b')));
  assert.ok(again.ok, again.text);
  await t.post('3/approve', t.now(3));
  const b = await t.started('b', 3);
  t.engine.stop(boss);
  await t.status(b, 'canceled');
});

test('a report that arrives during the parent\'s turn does not cost it another one', async () => {
  const t = await service();
  const boss = await t.manager(plan(task('a'), task('b')));
  await t.post('1/approve', t.now());
  t.engine.message(boss, 'How is it going?');
  await t.heard(boss, 2);
  await t.land(await t.started('a'), 'a.new');
  t.finish(boss);
  await t.status(boss, 'waiting');
  await settle();
  assert.equal(t.sent(boss).length, 2);
});

test('a failure is tried once more, then blocks what depends on it until you decide', async () => {
  const t = await service();
  const boss = await t.manager(plan(task('a'), task('b', { dependsOn: ['a'] })));
  await t.post('1/approve', t.now());
  const a = await t.started('a');
  const fail = () => t.session(a).o.onEvent({ type: 'turn_ended', outcome: 'failed', error: 'The model is overloaded' });
  fail();
  await t.heard(a, 2);
  assert.match(t.sent(a)[1], /last turn failed/);
  fail();
  await until('blocked', () => t.of('a').state === 'blocked');
  assert.match(t.of('a').detail, /overloaded/);
  await settle();
  assert.equal(t.sent(a).length, 2);
  assert.equal(t.of('b').state, 'planned');
  assert.equal(t.sent(boss).length, 1);

  await t.post('1/reassign/a', { provider: 'codex' });
  await until('a new agent', () => t.of('a').agentId && t.of('a').agentId !== a);
  const next = await t.started('a');
  assert.equal(t.engine.agent(a).status, 'canceled');
  assert.equal(t.engine.agent(next).provider, 'codex');
  // Blocked by the agent itself, and you say it is fine as it is.
  await t.call(next, 'report_blocker', { reason: 'Nothing needs to change' });
  t.finish(next);
  await until('blocked again', () => t.of('a').state === 'blocked');
  await t.post('1/done/a');
  await t.started('b');
});

test('an agent given a second task still owes a result for it', async () => {
  const t = await service();
  await t.post('', plan(task('a'), task('b', { dependsOn: ['a'] })));
  await t.post('1/approve', t.now());
  const a = await t.started('a');
  await t.land(a, 'a.new');
  await until('b', () => t.of('b').agentId === a && t.sent(a).at(-1)!.includes('Do b'));
  const n = t.sent(a).length;
  t.finish(a);
  await t.heard(a, n + 1);
  assert.match(t.sent(a).at(-1)!, /did not call submit_change/);
});

test('a lead whose team did all of its task is done without a change of its own', async () => {
  const t = await service();
  await t.post('', plan(task('lead', { role: 'Feature Lead' })));
  await t.post('1/approve', t.now());
  const lead = await t.started('lead');
  await t.call(lead, 'propose_plan', plan(task('part')));
  t.finish(lead);
  await t.status(lead, 'waiting');
  await t.post('2/approve', t.now(2));
  await t.land(await t.started('part', 2), 'part.new');
  await t.heard(lead, 2);
  t.session(lead).o.onEvent({ type: 'text', text: 'My team added part.new' });
  t.finish(lead);
  await until('done', () => t.now().state === 'done');
  assert.equal(t.of('lead').result, 'My team added part.new');
});

test('you can write a plan by hand, and send a proposed one back', async () => {
  const t = await service();
  await assert.rejects(t.post('', plan(task('a', { role: 'Wizard' }))), /does not exist/);
  await assert.rejects(t.post('', { goal: 5 }), /was not accepted/);
  await t.post('', plan(task('a')));
  await t.engine.openProject(t.repo, '', '');
  await assert.rejects(t.post('1/approve', t.now()), /Set a check command/);
  assert.equal(t.now().state, 'proposed');
  await assert.rejects(t.post('1/return', { text: 'smaller' }), /You wrote this plan/);
  await t.post('1', plan(task('z')));
  assert.equal(t.now().tasks[0].id, 'z');
  await t.post('1/cancel');

  const boss = await t.manager(plan(task('a')));
  await t.post('2/return', { text: 'Split it' });
  await t.heard(boss, 2);
  assert.match(t.sent(boss)[1], /About your plan 2: Split it/);
  assert.equal(t.now(2).state, 'returned');
  await t.call(boss, 'propose_plan', plan(task('a'), task('b')));
  assert.deepEqual(t.engine.plans().map((p) => [p.id, p.state]), [[1, 'canceled'], [3, 'proposed']]);
});

test('after a restart a plan waits for you, and then goes on with the same agents', async () => {
  const t = await service();
  await t.post('', plan(task('a'), task('b', { dependsOn: ['a'] })));
  await t.post('1/approve', t.now());
  const a = await t.started('a');
  t.engine.close();
  const next = t.start();
  const now = (): Plan => next.engine.plans()[0];
  assert.equal(now().state, 'paused');
  assert.equal(next.engine.agent(a).status, 'disconnected');
  await settle();
  assert.equal(t.sent(a).length, 1, 'nothing goes on by itself');
  await next.team.routes.at(-1)!('POST', ['plans', '1', 'continue'], {});
  await t.heard(a, 2);
  assert.match(t.sent(a)[1], /Orvyn was closed while you worked/);
  assert.equal(now().tasks[0].agentId, a);
});

test('a role from an earlier Orvyn gets its new tool, and an edited one stays yours', async () => {
  const { db, team } = await setup();
  const names = { all: [], writing: [] };
  assert.ok(new Roles(db, names).list().every((r) => r.version === 1), 'opening again changes nothing');
  team.roles.save({ ...team.roles.current('feature-lead'), instructions: 'Mine' }, 'feature-lead');
  db.prepare("UPDATE roles SET tools = '[]' WHERE id = 'project-manager'").run();
  const roles = new Roles(db, names);
  assert.ok(roles.current('project-manager').tools.includes('propose_plan'));
  assert.equal(roles.current('project-manager').version, 2);
  assert.equal(roles.current('feature-lead').instructions, 'Mine');

  // A role that was already upgraded once, before get_impact existed.
  db.prepare("UPDATE roles SET version = 2, tools = replace(tools, '\"get_impact\",', '') WHERE id = 'worker'").run();
  const later = new Roles(db, names);
  assert.ok(later.current('worker').tools.includes('get_impact'));
  assert.equal(later.current('worker').version, 3);
  // Taking the tool away is an edit, and stays.
  team.roles.save({ ...later.current('worker'), tools: later.current('worker').tools.filter((x) => x !== 'get_impact') }, 'worker');
  assert.equal(new Roles(db, names).current('worker').version, 4);
});
