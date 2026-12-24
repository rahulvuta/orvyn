import { KEY, LOG, SUMS_LOG } from './standins.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Provider } from '../src/shared/types.ts';
import { launch, Outside, probe } from '../src/server/outside.ts';
import { Roles } from '../src/server/roles.ts';
import { outsideServer } from './outside-server.ts';
import { setup, until } from './service.ts';

const file = join(import.meta.dirname, 'outside-server.ts');
const sums = { name: 'sums', command: process.execPath, args: [file], key: 'SUMS_KEY' };
const script = 'cd && unset ORVYN_AGENT_TOKEN && exec "$@"';
const PROVIDERS: Provider[] = ['claude', 'codex'];

/** What the newest stand-in program was started with. */
const seen = () => readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const opened = (p: Provider) => { const { mcpServers, config } = seen().filter((x) => x.provider === p).at(-1); return mcpServers ?? Object.fromEntries(Object.entries(config).map(([k, v]) => [k.replace('mcp_servers.', ''), v])); };

async function team() {
  const t = await setup({ adapters: true });
  const { roles } = t.team;
  const api = (method: string, path: string, body: Record<string, any> = {}) => t.team.routes[1](method, path.split('/'), body) as Promise<any>;
  const grant = (server: string, role = 'architect') => roles.save({ ...roles.current(role), servers: [server] }, role);
  const start = async (provider: Provider, task: string, role = 'architect') => t.engine.createAgent({ provider, model: 'stand-in', task, role: roles.current(role) });
  const asked = async (id: string) => { await until('an approval', async () => (await t.engine.state()).approvals.some((a) => a.agentId === id)); return (await t.engine.state()).approvals.find((a) => a.agentId === id)!; };
  const tool = (id: string) => t.engine.history(id).filter((e) => e.type === 'tool').at(-1)?.data;
  after(() => t.engine.close());
  return { ...t, roles, api, grant, start, asked, tool };
}

test('an agent calls a tool on a real outside server, only after the user allows that call', async () => {
  const t = await team();
  const s = await t.api('POST', 'servers', { ...sums, key: 'SUMS_LOG' });
  t.grant(s.id);
  for (const p of PROVIDERS) {
    const id = await t.start(p, 'call sums add {"a":2,"b":40}');
    const a = await t.asked(id);
    assert.equal(a.kind, 'outside');
    assert.match(a.action, /^sums: .*add.*\{\s+"a": 2,\s+"b": 40\s+\}/);
    assert.equal(existsSync(SUMS_LOG), p === 'codex', 'nothing runs before the answer');
    t.engine.decide(a.id, { allow: true });
    await t.status(id, 'completed');
    assert.equal(t.tool(id)!.state, 'ok');
    assert.equal(t.tool(id)!.summary, 'sums: add');
    assert.match(t.tool(id)!.output, /The sum is 42/);

    t.engine.message(id, 'call sums add {"a":5,"b":5}');
    t.engine.decide((await t.asked(id)).id, { allow: false });
    await until('a refusal', () => t.tool(id)!.state === 'failed');
    assert.doesNotMatch(readFileSync(SUMS_LOG, 'utf8'), /5\+5/);
  }
  assert.deepEqual(seen().findLast((x) => x.typed).typed, { action: 'decline', content: null, _meta: null }, 'a server cannot ask for typed input');
});

test('only the granted role gets the server, with these exact settings', async () => {
  const t = await team();
  const cmd = await t.api('POST', 'servers', sums);
  const web = await t.api('POST', 'servers', { name: 'far', url: 'http://127.0.0.1:9/mcp', key: 'SUMS_KEY' });
  assert.ok(t.roles.list().every((r) => !r.servers.length), 'a new server is granted to no role');
  for (const p of PROVIDERS) { await t.status(await t.start(p, 'nothing'), 'completed'); assert.deepEqual(Object.keys(opened(p)).filter((n) => n !== 'orvyn'), []); }

  t.roles.save({ ...t.roles.current('architect'), servers: [cmd.id, web.id] }, 'architect');
  for (const p of PROVIDERS) await t.status(await t.start(p, 'nothing'), 'completed');
  const run = { command: '/bin/sh', args: ['-c', script, 'orvyn', process.execPath, file] };
  const claude = opened('claude'), codex = opened('codex');
  assert.equal(claude.orvyn.alwaysLoad, true, 'the agent sees what each tool of Orvyn takes before it calls one');
  assert.deepEqual(claude.sums, { alwaysLoad: true, ...run, env: { SUMS_KEY: '${SUMS_KEY}' } });
  assert.deepEqual(claude.far, { alwaysLoad: true, type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer ${SUMS_KEY}' } });
  assert.deepEqual(codex.sums, { ...run, env_vars: ['SUMS_KEY'], required: false, default_tools_approval_mode: 'prompt' });
  assert.deepEqual(codex.far, { url: 'http://127.0.0.1:9/mcp', bearer_token_env_var: 'SUMS_KEY', required: false, default_tools_approval_mode: 'prompt' });
  const start = seen().findLast((x) => x.provider === 'claude');
  assert.ok(start.strict && start.allowed.every((x: string) => x.startsWith('mcp__orvyn__')), 'no outside tool skips the question');
  assert.ok(start.denied.includes('ReadMcpResourceTool'));

  for (const p of PROVIDERS) { await t.status(await t.start(p, 'nothing', 'context-manager'), 'completed'); assert.equal(opened(p).sums, undefined, 'other roles do not get it'); }
  assert.equal(readFileSync(LOG, 'utf8').includes(KEY), false, 'the key itself is on no command line');
  assert.equal(JSON.stringify(['outside_servers', 'roles', 'events'].map((x) => t.db.prepare(`SELECT * FROM ${x}`).all())).includes(KEY), false);
});

test('a server runs in the home folder with its own key, and with nothing else of yours or of Orvyn', async () => {
  const t = await team();
  t.grant((await t.api('POST', 'servers', sums)).id);
  for (const p of PROVIDERS) {
    const id = await t.start(p, 'call sums surroundings {}');
    t.engine.decide((await t.asked(id)).id, { allow: true });
    await t.status(id, 'completed');
    const { cwd, env, key } = JSON.parse(t.tool(id)!.output);
    assert.equal(cwd, realpathSync(homedir()), 'not the worktree, where an agent could plant a file');
    assert.equal(key, KEY);
    for (const name of ['ORVYN_AGENT_TOKEN', 'SUMS_PRIVATE']) assert.ok(!env.includes(name), name);
  }
});

test('the token is removed even where a provider passes everything on', () => {
  process.env.ORVYN_AGENT_TOKEN = 'secret';
  const { command, args } = launch({ id: '', name: 'x', command: '/usr/bin/env', args: [], url: '', key: '' });
  assert.doesNotMatch(execFileSync(command, args, { encoding: 'utf8' }), /ORVYN_AGENT_TOKEN/);
  delete process.env.ORVYN_AGENT_TOKEN;
});

test('an agent works on without a server that fails, has no key or shares a name, and says which', async () => {
  const t = await team();
  const broken = await t.api('POST', 'servers', { ...sums, name: 'broken', args: [file, 'broken'] });
  const late = await t.api('POST', 'servers', { ...sums, name: 'late', args: [file, 'broken'] });
  const keyless = await t.api('POST', 'servers', { ...sums, name: 'keyless', key: 'SUMS_ABSENT' });
  assert.equal(keyless.keyMissing, true);
  t.roles.save({ ...t.roles.current('architect'), servers: [broken.id, late.id, keyless.id] }, 'architect');
  const said = (id: string) => t.engine.history(id).map((e) => e.data.detail ?? '').join('\n');
  for (const p of PROVIDERS) {
    const id = await t.start(p, 'nothing');
    await t.status(id, 'completed');
    assert.match(said(id), /Working without the tool server broken: /);
    await until('news of the slow one', () => /Working without the tool server late: /.test(said(id)));
    assert.match(said(id), /Working without the tool server keyless: SUMS_ABSENT is not set/);
    assert.equal(opened(p).keyless, undefined);
  }

  t.grant((await t.api('POST', 'servers', sums)).id);
  process.env.STANDIN_CODEX_SERVERS = '{"sums":{"command":"mine"}}';
  const id = await t.start('codex', 'nothing');
  await t.status(id, 'completed');
  delete process.env.STANDIN_CODEX_SERVERS;
  assert.match(said(id), /your own Codex settings have one with that name/);
  assert.deepEqual([opened('codex')['sums.enabled'], opened('codex').sums], [false, undefined], 'your own server stays off');
});

test('testing a server lists its tools, or says why it fails without showing the key', async () => {
  const t = await team();
  const s = await t.api('POST', 'servers', sums);
  assert.deepEqual((await t.api('POST', `servers/${s.id}/test`)).map((x: any) => x.name), ['add', 'surroundings']);
  const broken = await t.api('POST', 'servers', { ...sums, name: 'broken', args: [file, 'broken'] });
  await assert.rejects(t.api('POST', `servers/${broken.id}/test`), (e: Error) => /broken did not start/.test(e.message) && /no licence for \[hidden key\]/.test(e.message) && !e.message.includes(KEY));
  await assert.rejects(probe({ ...s, command: 'no-such-program-here' }), /did not start[^]*not found/);
  await assert.rejects(probe({ ...s, key: 'SUMS_ABSENT' }), /SUMS_ABSENT is not set/);
  await assert.rejects(probe({ ...s, command: 'sleep', args: ['30'] }, 300), /did not start.*timed out/i);
});

test('a server at a URL is reached with the key as a bearer token', async () => {
  const web = http.createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(401).end();
    const server = outsideServer(), transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((ok) => web.listen(0, '127.0.0.1', ok));
  after(() => { web.closeAllConnections(); web.close(); });
  const t = await team();
  const far = await t.api('POST', 'servers', { name: 'far', url: `http://127.0.0.1:${(web.address() as AddressInfo).port}/mcp`, key: 'SUMS_KEY' });
  assert.equal((await t.api('POST', `servers/${far.id}/test`)).length, 2);
  await assert.rejects(probe({ ...far, key: '' }), /far did not answer/);
  t.grant(far.id);
  for (const p of PROVIDERS) {
    const id = await t.start(p, 'call far add {"a":1,"b":1}');
    t.engine.decide((await t.asked(id)).id, { allow: true });
    await until('the sum', () => /The sum is 2/.test(t.tool(id)?.output ?? ''));
  }
});

test('what is reviewed is what is saved, and unsafe entries are refused', async () => {
  const t = await team();
  const { id: _, ...review } = await t.api('POST', 'servers/review', sums);
  assert.deepEqual(await t.api('GET', 'servers'), [], 'a review saves nothing');
  const { id, ...saved } = await t.api('POST', 'servers', review);
  assert.deepEqual(saved, review);
  for (const [bad, why] of [
    [{ name: 'orvyn' }, /reserved/], [{ name: 'a__b' }, /short name/], [{ name: 'sums' }, /already has that name/], [{ command: '' }, /either a command or a URL/],
    [{ url: 'https://x.test' }, /either a command or a URL/], [{ command: '', url: 'http://x.test/mcp' }, /Use https/], [{ command: '', url: 'file:///etc/passwd' }, /not a web address/],
    [{ command: '', url: 'https://me:pw@x.test' }, /password in the URL/], [{ command: '', url: 'https://x.test/?api_key=abc' }, /holds a key/],
    [{ args: ['--token=abc'] }, /holds a key/], [{ args: ['ghp_abcdefghijklmnopqrstuvwxyz'] }, /holds a key/], [{ args: ['${ORVYN_AGENT_TOKEN}'] }, /does not fill in/],
    [{ key: 'sk-not-a-name' }, /name of an environment variable/], [{ key: 'ORVYN_AGENT_TOKEN' }, /name of an environment variable/], [{ args: 'x' }, /must be text/],
  ] as const) await assert.rejects(t.api('POST', 'servers', Object.assign({}, sums, { name: 'other' }, bad)), why);
  assert.throws(() => t.grant('made-up'), /outside servers from the list/);
  await t.api('POST', `servers/${id}/remove`);
  assert.deepEqual(await t.api('GET', 'servers'), []);
});

test('a grant is a new version of the role, and an agent keeps the one it started with', async () => {
  const t = await setup();
  const { roles } = t.team;
  const s = new Outside(t.db).add(sums);
  const before = await t.add('claude', 'architect');
  const granted = roles.save({ ...roles.current('architect'), servers: [s.id] }, 'architect');
  assert.equal(granted.version, 2);
  assert.deepEqual(t.session(before).o.outside, []);
  const later = await t.add('codex', 'architect');
  assert.deepEqual(t.session(later).o.outside, [s]);
  assert.match(t.session(later).o.instructions, /from outside Orvyn: sums/);
  roles.save({ ...granted, servers: [] }, 'architect');
  for (const [id, has] of [[before, []], [later, [s]]] as const) {
    t.session(id).o.onEvent({ type: 'closed', reason: 'gone' });
    t.engine.message(id, 'continue');
    await t.heard(id, 2);
    assert.deepEqual(t.session(id).o.outside, has, 'its session opens again with the same servers');
  }
});

test('roles stored before outside servers keep working', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE roles (id TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL, instructions TEXT NOT NULL, provider TEXT, model TEXT NOT NULL, access TEXT NOT NULL, tools TEXT NOT NULL, PRIMARY KEY (id, version)); INSERT INTO roles VALUES ('mine', 3, 'Mine', 'Do it', NULL, '', 'read', '[]')");
  for (let i = 0; i < 2; i++) assert.deepEqual(new Roles(db, { all: [], writing: [] }).current('mine'), { id: 'mine', version: 3, name: 'Mine', instructions: 'Do it', provider: null, model: '', access: 'read', tools: [], servers: [] });
});
