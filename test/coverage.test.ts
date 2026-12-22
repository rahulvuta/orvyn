import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { learn, testsThatRan } from '../src/server/coverage.ts';
import { openDb } from '../src/server/db.ts';
import { git, tempRepo } from '../spikes/shared.ts';
import { setup as service, until } from './service.ts';

// These tests are such checks themselves, and what they start must not think it is part of them.
delete process.env.NODE_V8_COVERAGE;
delete process.env.NODE_TEST_CONTEXT;

const never = new AbortController().signal;
const project = (files: Record<string, string>) => {
  const repo = realpathSync(tempRepo({ 'package.json': '{"type":"module"}' }));
  for (const [name, body] of Object.entries(files)) { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), body); }
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'code');
  return { repo, commit: git(repo, 'rev-parse', 'HEAD').trim() };
};
/** What each test ran, as it is kept after a check. */
async function ranBy({ repo, commit }: { repo: string; commit: string }, command: string) {
  const db = openDb(':memory:');
  await learn(db, { place: repo, repo, commit }, `${command} && touch passed`, never);
  assert(existsSync(join(repo, 'passed')), command);
  return Object.fromEntries(db.prepare('SELECT node, tests FROM coverage').all().map((r) => [r.node, JSON.parse(r.tests as string)]));
}

const code = {
  'src/tools.ts': `type Line = { é: number };
export function total(lines: Line[]): number { return lines.map((l: Line): number => l.é).length; }
export async function later(x: number): Promise<number> { return x; }
export const twice = <T,>(x: T): T[] => [x, x];
export const cast = (x: unknown) => String(x) as 'a';
export const sure = (x?: number): number => x!;
export function unused(): number { return 0; }
export class Till {
  drawer: number;
  constructor(drawer: number) { this.drawer = drawer; }
  open(): number { return this.drawer; }
  get size(): number { return 1; }
  close(): number { return 0; }
}
`,
  'src/old.cjs': 'function legacy() { return 1; }\nfunction dusty() {}\nmodule.exports = { legacy, dusty };\n',
  'src/registry.ts': 'export const find = async (name: string): Promise<any> => import(`./${name}`);\n',
  'test/by-name.test.ts': `import { test } from 'node:test';
import { find } from '../src/registry.ts';
test('by name', async () => {
  const t = await find('tools.ts');
  t.total([]); await t.later(1); t.twice(1); t.cast(1); t.sure(1);
  const till = new t.Till(1); till.open(); till.size;
  (await find('old.cjs')).default.legacy();
});
`,
  'test/imports.test.ts': "import { test } from 'node:test';\nimport * as tools from '../src/tools.ts';\ntest('only imports', () => { void tools; });\n",
};
const byName = ['test/by-name.test.ts'];

test('a test is known by the functions it really called, however it found them', async () => {
  const p = project(code);
  assert.deepEqual(await ranBy(p, `node --test && echo '{"result":[{"url' > "$NODE_V8_COVERAGE/coverage-1-1-0.json" && echo null > "$NODE_V8_COVERAGE/coverage-2-1-0.json"`), {
    'src/registry.ts#find': byName, 'src/tools.ts#total': byName, 'src/tools.ts#later': byName, 'src/tools.ts#twice': byName, 'src/tools.ts#cast': byName, 'src/tools.ts#sure': byName,
    'src/tools.ts#Till': byName, 'src/tools.ts#Till.open': byName, 'src/tools.ts#Till.size': byName, 'src/old.cjs#legacy': byName,
  });
});

test('a route handler written in place counts for its file, a callback that runs on import does not', async () => {
  const p = project({
    'src/app.ts': "const routes = new Map<string, () => number>();\nexport const app = { get(path: string, fn: () => number) { routes.set(path, fn); } };\nexport const ask = (path: string) => routes.get(path)!();\n",
    'src/server.ts': "import { app } from './app.ts';\napp.get('/x', () => 1);\n",
    'src/start.ts': "export const list = [1].map((n) => n);\n",
    'test/route.test.ts': "import { test } from 'node:test';\nimport { ask } from '../src/app.ts';\nimport '../src/server.ts';\nimport '../src/start.ts';\ntest('asks', () => { ask('/x'); });\n",
  });
  assert.deepEqual((await ranBy(p, 'node --test'))['src/server.ts'], ['test/route.test.ts']);
  assert.equal((await ranBy(p, 'node --test'))['src/start.ts'], undefined);
});

test('tests that share a process are not told apart, so nothing is recorded', async () => {
  assert.deepEqual(await ranBy(project(code), 'node --test --test-isolation=none'), {});
});

test('threads are told apart, and a thread that a test starts belongs to that test', async () => {
  const p = project({
    'src/a.ts': 'export function a(): void {}\nexport function b(): void {}\n',
    'src/job.ts': "import { b } from './a.ts';\nb();\n",
    'test/one.test.ts': "import { a } from '../src/a.ts';\na();\n",
    'test/two.test.ts': "import { Worker } from 'node:worker_threads';\nimport { test } from 'node:test';\ntest('works in a thread', async () => { const w = new Worker('./src/job.ts'); await new Promise((ok) => w.on('exit', ok)); });\n",
    'runner.mjs': "import { Worker } from 'node:worker_threads';\nfor (const n of ['one', 'two']) new Worker(`./test/${n}.test.ts`);\n",
  });
  assert.deepEqual(await ranBy(p, 'node --test'), { 'src/a.ts#a': ['test/one.test.ts'], 'src/a.ts#b': ['test/two.test.ts'] });
  assert.deepEqual(await ranBy(p, 'node runner.mjs'), { 'src/a.ts#a': ['test/one.test.ts'] }, 'whose thread that was cannot be known here');
});

test('a process that a test starts is left out, and so is a script that is not a test', async () => {
  const p = project({
    'src/cli.ts': 'export function main(): void {}\nmain();\n',
    'test/cli.test.ts': "import { test } from 'node:test';\nimport { execFileSync } from 'node:child_process';\ntest('starts it', () => { execFileSync(process.execPath, ['src/cli.ts']); });\n",
  });
  assert.deepEqual(await ranBy(p, 'node src/cli.ts && node --test'), {});
});

test('when other text ran than the one in Git, only the file is recorded, and only if a function of it was called', async () => {
  const p = project({
    ...code,
    'hook.mjs': "import { registerHooks } from 'node:module';\nregisterHooks({ load(url, context, next) { const r = next(url, context); return url.includes('/src/tools') ? { ...r, source: `const added = () => 1; added();\\n${r.source}` } : r; } });\n",
  });
  assert.deepEqual(await ranBy(p, 'node --import ./hook.mjs --test'), { 'src/registry.ts#find': byName, 'src/tools.ts': byName, 'src/old.cjs#legacy': byName });
});

test('a record is replaced as a whole, but only by a run that passes, and the folder is always deleted', async () => {
  const db = openDb(':memory:'), { repo, commit } = project(code);
  const add = (...row: string[]) => db.prepare('INSERT INTO coverage VALUES (?, ?, ?, ?)').run(...row);
  add(repo, 'gone.ts#gone', 'old', '["test/gone.test.ts"]');
  add('/other', 'src/tools.ts#total', 'old', '["test/other.test.ts"]');
  const run = async (command: string, signal: AbortSignal) => {
    await learn(db, { place: repo, repo, commit }, `echo "$NODE_V8_COVERAGE" > folder; ${command}`, signal);
    const folder = readFileSync(join(repo, 'folder'), 'utf8').trim();
    assert.match(folder, /orvyn-coverage-/);
    assert(!existsSync(folder), command);
    return testsThatRan(db, repo, ['gone.ts#gone', 'src/tools.ts#total', 'src/tools.ts#unused']).map((r) => ({ ...r }));
  };
  const before = [{ test: 'test/gone.test.ts', id: 'gone.ts#gone', commit: 'old' }];
  assert.deepEqual(await run('node --test; exit 1', never), before);
  assert.deepEqual(await run('sleep 30', AbortSignal.timeout(300)), before);
  assert.deepEqual(await run('node --test', never), [{ test: byName[0], id: 'src/tools.ts#total', commit }]);

  process.env.NODE_V8_COVERAGE = join(repo, 'mine');
  try { await learn(db, { place: repo, repo, commit }, 'touch started', never); } finally { delete process.env.NODE_V8_COVERAGE; }
  assert(!existsSync(join(repo, 'started')), 'who measures already is left alone');
});

test('the check itself runs without it, and what is learned after it never holds up the next change', async () => {
  const t = await service({ check: 'echo "[$NODE_V8_COVERAGE]"; if [ -n "$NODE_V8_COVERAGE" ]; then echo "$NODE_V8_COVERAGE" >> ../learning; sleep 30; fi' });
  const folders = () => { const file = join(t.engine.agents()[0].worktree!, '../learning'); return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []; };
  const pass = async (n: number) => {
    const a = await t.add('claude');
    t.write(a, `${n}\n`, `${n}.txt`);
    assert.ok((await t.call(a, 'submit_change', { summary: 'Work' })).ok);
    const { id } = t.engine.lastChange(a)!;
    await until(`#${id} to pass`, () => t.engine.change(id).state === 'awaiting');
    assert.equal((await t.queue.routes('GET', ['changes', String(id)], {}) as any).validation.together.output, '[]');
    await until('the learning', () => folders().length === n);
    return id;
  };
  await t.queue.land(await pass(1));
  const at = Date.now();
  await pass(2);
  assert(Date.now() - at < 10_000);
  assert(!existsSync(folders()[0]));
  await t.queue.close();
  assert(!existsSync(folders()[1]));
});

test('the whole way: a passing check teaches which test to name for the next change and for an agent that asks', async () => {
  const t = await service({ check: 'env -u NODE_TEST_CONTEXT npm test', shop: true, impact: true });
  const [a, b] = [await t.add('claude'), await t.add('codex')];
  const submit = async (id: string) => {
    const r = await t.call(id, 'submit_change', { summary: 'Work' });
    assert.ok(r.ok, r.text);
    const { id: n } = t.engine.lastChange(id)!;
    await until(`#${n} to pass, it is ${t.engine.change(n).state}`, () => t.engine.change(n).state === 'awaiting');
    return n;
  };
  mkdirSync(join(t.engine.agent(a).worktree!, 'test'), { recursive: true });
  t.write(a, "import { test } from 'node:test';\ntest('by name', async () => { const { findProduct } = await import(['..', 'src', 'catalog.ts'].join('/')); findProduct('mug'); });\n", 'test/name.test.ts');
  const first = await submit(a);
  await until('the record', () => t.db.prepare("SELECT 1 FROM coverage WHERE tests LIKE '%name.test.ts%'").get());
  await t.queue.land(first);
  const asked = await t.call(b, 'get_impact', { id: 'findProduct' });
  const landed = git(t.repo, 'rev-parse', '--short=7', 'orvyn/integration').trim();
  assert.ok(asked.text.includes(`\n\nTests that ran it last time, at commit ${landed}, though the compiler sees no link:\ntest/name.test.ts`), asked.text);
  assert.equal(asked.text.match(/test\/cart\.test\.ts/g)?.length, 2, 'a linked test is named once, by its link');

  const file = join(t.engine.agent(b).worktree!, 'src/catalog.ts'), text = readFileSync(file, 'utf8');
  writeFileSync(file, text.replace(/(function findProduct[^]*?\{)/, '$1 void 0;'));
  assert.notEqual(readFileSync(file, 'utf8'), text);
  assert.match((await t.call(b, 'check_change', {})).text, /Tests to run:[^]*test\/name\.test\.ts: ran this code last time/);
  const n = await submit(b);
  const impact = async () => (await t.impacts!.routes('GET', ['changes', String(n), 'impact'], {}) as any).impact;
  await until('the prediction', impact);
  const { tests } = await impact();
  assert.deepEqual(tests.filter((x: any) => x.ran), [{ id: 'test/name.test.ts', name: 'name.test.ts', kind: 'file', file: 'test/name.test.ts', line: 1, steps: 1, via: 'findProduct', edited: false, ran: true }]);
  assert.deepEqual(tests.filter((x: any) => !x.ran).map((x: any) => x.name).sort(), ['adds up the cart', 'charges the cart total', 'prints dollars on the invoice']);
});
