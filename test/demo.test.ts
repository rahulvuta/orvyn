import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { git } from '../spikes/shared.ts';

const ROOT = join(import.meta.dirname, '..');
const PRICE = 'a $20 cart pays for shipping';

const until = async <T>(what: string, ok: () => T | Promise<T>): Promise<NonNullable<T>> => {
  for (const end = Date.now() + 180_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
    const found = await ok();
    if (found) return found;
  }
  throw new Error(`timed out waiting for ${what}`);
};

/** The demo as a process, with a temporary folder of its own and stand-ins for claude and codex that note that they ran. */
function launch(t: TestContext, programs: Record<string, string> = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-demotest-')));
  const tmp = join(base, 'tmp'), bin = join(base, 'bin'), ran = join(base, 'ran'), mine = join(base, 'mine');
  mkdirSync(tmp); mkdirSync(bin);
  for (const [name, body] of Object.entries({ claude: `echo claude "$@" >> '${ran}'`, codex: `echo codex "$@" >> '${ran}'`, ...programs })) writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  // The port and the folder of the user's own Orvyn must not be used. The other variable would make the shop's tests report to this run.
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmp, ORVYN_NO_OPEN: '1', ORVYN_DEMO_PACE: '0.2', ORVYN_HOME: mine, ORVYN_PORT: '1' };
  delete env.NODE_TEST_CONTEXT;
  const demo = spawn(process.execPath, [join(ROOT, 'demo/main.ts')], { env });
  let out = '';
  for (const s of [demo.stdout, demo.stderr]) s.setEncoding('utf8').on('data', (d) => { out += d; });
  const ended = once(demo, 'exit');
  t.after(() => { demo.kill('SIGKILL'); rmSync(base, { recursive: true, force: true }); });

  /** It and every process below it. */
  const tree = () => {
    const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=']).toString().trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number));
    const found = [demo.pid!];
    for (let i = 0; i < found.length; i++) for (const [pid, parent] of rows) if (parent === found[i]) found.push(pid);
    return found;
  };
  /** Stops it and checks that nothing of it is left behind. */
  const stop = async (signal: NodeJS.Signals) => {
    const processes = tree();
    demo.kill(signal);
    assert.deepEqual(await ended, [0, null], out);
    assert.deepEqual(readdirSync(tmp).filter((f) => f.startsWith('orvyn-')), [], 'its temporary folder is gone');
    await until('its processes to end', () => processes.every((pid) => { try { process.kill(pid, 0); return false; } catch { return true; } }));
    assert.doesNotMatch(execFileSync('ps', ['-A', '-o', 'command=']).toString(), new RegExp(tmp));
    assert.deepEqual([existsSync(ran), existsSync(mine)], [false, false], 'no claude or codex ran, and nothing of the user was used');
  };
  return { demo, tmp, ended, stop, out: () => out };
}

/** What a browser does: opens the printed link, and then only talks HTTP. */
async function browser(t: TestContext, d: ReturnType<typeof launch>) {
  const link = await until('the link', () => d.out().match(/http:\/\/127\.0\.0\.1:\d+\/\?key=[0-9a-f]+/)?.[0]);
  const { origin } = new URL(link);
  const cookie = (await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0];
  const get = async (path: string) => (await fetch(`${origin}/api/${path}`, { headers: { cookie } })).json() as Promise<any>;
  const post = async (path: string, body: object = {}) => {
    const r = await fetch(`${origin}/api/${path}`, { method: 'POST', headers: { cookie, origin }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() as any };
  };
  const messages: any[] = [];
  /** Opens the live stream, as the page does once it has loaded. */
  const watch = async () => {
    const abort = new AbortController();
    t.after(() => abort.abort());
    const stream = await fetch(`${origin}/api/events`, { headers: { cookie }, signal: abort.signal });
    void (async () => {
      let rest = '';
      const reader = stream.body!.pipeThrough(new TextDecoderStream()).getReader();
      for (let chunk; !(chunk = await reader.read()).done;) {
        const parts = (rest + chunk.value).split('\n\n');
        rest = parts.pop()!;
        for (const part of parts) for (const line of part.split('\n')) if (line.startsWith('data: ')) messages.push(JSON.parse(line.slice(6)));
      }
    })().catch(() => {}); // it ends with the demo
  };
  return { get, post, watch, messages };
}

test('the demo tells its whole story with recorded agents and real merging and tests, and leaves nothing behind', async (t) => {
  const d = launch(t), b = await browser(t, d);
  await new Promise((r) => setTimeout(r, 1000));
  const before = await b.get('state');
  assert.deepEqual([before.demo, before.agents, before.project.checkCommand], [true, [], 'npm test'], 'the agents wait for a browser');
  await b.watch();

  const state = () => b.get('state');
  const change = (id: number, is: string) => until(`change ${id} ${is}`, async () => (await state()).changes.find((c: any) => c.id === id && c.state === is));
  const breaks = await until('the preview to break', () => b.messages.find((m) => m.kind === 'previews' && m.previews[0]?.state === 'breaks'));
  assert.deepEqual(breaks.previews[0].names, [PRICE]);
  assert.equal(b.messages.slice(0, b.messages.indexOf(breaks)).some((m) => m.event?.type === 'change'), false, 'before anybody handed in');

  const first = await change(1, 'awaiting'), second = await change(2, 'submitted');
  const agents = (await state()).agents;
  assert.deepEqual([first, second].map((c) => agents.find((a: any) => a.id === c.agentId).name), ['Claude 1', 'Codex 1']);
  assert.deepEqual(agents.map((a: any) => a.model), ['Recorded', 'Recorded']);
  const said = async (id: string): Promise<string[]> => (await b.get(`agents/${id}/history`)).filter((e: any) => e.type === 'text').map((e: any) => e.data.text);
  for (const a of agents) assert.ok((await said(a.id)).some((s) => s.startsWith('Orvyn warned me')), `${a.name} heard of the break`);

  assert.equal((await b.post('changes/1/land')).status, 200);
  await until('the block', () => b.messages.some((m) => m.change?.id === 2 && m.change.state === 'blocked'));
  assert.match((await b.get('changes/2')).validation.together.output, /a \$20 cart pays for shipping/);
  const codex = agents[1].id;
  await until('the evidence', async () => (await b.get(`agents/${codex}/history`)).some((e: any) => e.type === 'user' && /#2 .* is blocked and did not land[^]*a \$20 cart pays for shipping/.test(e.data.text)));

  await change(3, 'awaiting');
  assert.equal((await b.post('changes/3/land')).status, 200);
  await change(3, 'landed');
  const shop = (await state()).project.path;
  const landed = (file: string, commit = 'orvyn/integration') => git(shop, 'show', `${commit}:${file}`);
  assert.match(landed('src/cart.ts'), /\* 100\)/);
  assert.match(landed('src/shipping.ts'), /cartTotal\(lines\) >= 5000 \? 0 : 5/);
  assert.deepEqual([landed('test/cart.test.ts'), landed('test/shipping.test.ts')], [landed('test/cart.test.ts', first.head), landed('test/shipping.test.ts', second.head)], 'the fix left the tests as they were');

  // Anything else gets the plain answer: a message, a new agent, and another repository.
  const [claude] = agents;
  await b.post(`agents/${claude.id}/message`, { text: 'Now add coupons' });
  await until('its answer', async () => (await said(claude.id)).at(-1)!.includes('npm start'));
  await until('it is done', async () => (await state()).agents[0].status === 'completed');
  const { body: { id } } = await b.post('agents', { provider: 'codex', model: 'Recorded', task: 'Add coupons' });
  await until('the new agent to say so', async () => (await state()).agents.some((a: any) => a.id === id && a.status === 'blocked' && a.activity.includes('npm start')));
  assert.equal(git((await state()).agents[2].worktree, 'status', '--porcelain'), '');
  assert.match((await b.post('project', { path: ROOT })).body.error, /demo keeps to its own shop/);

  // The pages that would ask your own claude and codex.
  assert.deepEqual((await b.post('sessions', { provider: 'codex', project: shop })).body.sessions, []);
  assert.deepEqual((await b.post('sessions', { provider: 'claude', project: shop })).body.sessions, []);
  assert.ok((await b.get('guests')).steps.length);
  await d.stop('SIGTERM');
});

for (const signal of ['SIGINT', 'SIGHUP'] as const) test(`${signal} in the middle of the story stops the demo and deletes its folder`, async (t) => {
  const d = launch(t), b = await browser(t, d);
  await b.watch();
  await until('a test run', () => b.messages.some((m) => m.kind === 'previews' && m.previews[0]?.testing));
  await d.stop(signal);
});

test('a demo that cannot start deletes its folder too', async (t) => {
  const d = launch(t, { git: 'exit 1' });
  assert.deepEqual(await d.ended, [1, null], d.out());
  assert.match(d.out(), /The demo could not run/);
  assert.deepEqual(readdirSync(d.tmp).filter((f) => f.startsWith('orvyn-')), []);
});

test('npm start cannot reach the recorded agents', () => {
  const seen = new Set<string>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, from] of readFileSync(file, 'utf8').matchAll(/(?:\bfrom|\bimport\s*\(?)\s*'(\.{1,2}\/[^']+)'/g)) walk(resolve(dirname(file), from));
  };
  walk(join(ROOT, 'src/server/main.ts'));
  const files = [...seen].map((f) => relative(ROOT, f));
  assert.ok(files.includes('src/server/start.ts') && files.includes('src/server/adapters/claude.ts'), 'the walk follows imports');
  assert.deepEqual(files.filter((f) => f.startsWith('demo/')), []);
});
