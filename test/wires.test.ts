import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { GraphEdge, Wire } from '../src/shared/graph.ts';
import { getContext } from '../src/server/context.ts';
import { openDb } from '../src/server/db.ts';
import { Engine } from '../src/server/engine.ts';
import { extract, type Known } from '../src/server/extract.ts';
import { graphTools } from '../src/server/graph-tools.ts';
import { Graph } from '../src/server/graph.ts';
import { predict } from '../src/server/impact.ts';
import { join as pair, routeName } from '../src/server/wires.ts';
import { git, tempRepo } from '../spikes/shared.ts';
import { fakeAdapter } from './fake.ts';

type Files = Record<string, string | null>;
const commit = (repo: string, files: Files) => {
  for (const [name, body] of Object.entries(files)) {
    if (body === null) { rmSync(join(repo, name)); continue; }
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), body);
  }
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'change', '--allow-empty');
  return git(repo, 'rev-parse', 'HEAD').trim();
};
const newRepo = (files: Files) => { const repo = tempRepo({ 'README.md': 'x' }); commit(repo, files); return repo; };
const read = (repo: string, known: Record<string, Known> | null = null) => extract({ repo, commit: git(repo, 'rev-parse', 'HEAD').trim(), known });
/** Every link by name as one line, in order. */
const lines = (wired: GraphEdge[]) => wired.map((e) => `${e.from} ${e.kind} ${e.to} ${e.text}`).sort();
const links = (files: Files) => lines(read(newRepo(files)).wired);
const names = (files: Files, role: Wire['role']) => Object.values(read(newRepo(files)).changed).flatMap((f) => f.wires).filter((w) => w.role === role).map((w) => w.name).sort();

const shop: Files = {
  'server/app.ts': `import express from 'express';
import { list, one } from './users.ts';
import orders from './orders.ts';
const wrap = (fn: any) => (req: any, res: any) => fn(req, res);
export function start() {
  const app = express();
  app.get('/api/users', list);
  app.get('/api/users/me', (req, res) => res.json(1));
  app.get('/api/users/:id', wrap(one));
  app.use('/api/orders', orders);
  return app;
}
`,
  'server/users.ts': 'export function list(req: any, res: any) { res.json([]); }\nexport const one = async (req: any, res: any) => { res.json(1); };\n',
  'server/orders.ts': `import { Router } from 'express';
const router = Router();
router.post('/', create);
router.delete('/:id/', drop);
function create(req: any, res: any) {}
function drop(req: any, res: any) {}
export default router;
`,
  'web/api.ts': `const BASE = '/api';
export async function post(path: string, body: object = {}) { return fetch(\`\${BASE}/\${path}\`, { method: 'POST', body: JSON.stringify(body) }); }
`,
  'web/page.ts': `import axios from 'axios';
import { post } from './api.ts';
export const users = () => fetch('/api/users?sort=name');
export const user = (id: string) => axios.get('http://localhost:3000/api/users/' + id);
export const me = () => fetch('/api/users/me');
export const buy = () => post('orders', {});
export const cancel = (id: string) => fetch(\`/api/orders/\${id}\`, { method: 'DELETE' });
export const wrong = () => fetch('/api/users', { method: 'DELETE' });
`,
};
const shopLinks = [
  'web/page.ts#buy requests server/orders.ts#create POST /api/orders',
  'web/page.ts#cancel requests server/orders.ts#drop DELETE /api/orders/:param',
  'web/page.ts#me requests server/app.ts#start GET /api/users/me',
  'web/page.ts#user requests server/users.ts#one GET /api/users/:param',
  'web/page.ts#users requests server/users.ts#list GET /api/users',
];

test('a request leads to the handler of its route, through wrappers, mounted routers and constants', () => {
  assert.deepEqual(links(shop), shopLinks);
});

test('an address has one form however it is written', () => {
  for (const [from, to] of [
    ['/users/:id', 'GET /users/:param'], ['/users/{id}/', 'GET /users/:param'], ['/users/[id]', 'GET /users/:param'], ['/users/\0', 'GET /users/:param'], ['/users/:id(\\d+)', 'GET /users/:param'], ['/users/:id?', 'GET /users/:param'],
    ['https://a.b:80/users/?q=/x#y', 'GET /users'], ['\x01/users', 'GET /users'], ['/', 'GET /'],
    ['users', null], ['/v\0/x', null], ['/a/\x02', null], ['/files/*', null], ['/[...all]', null], ['\0/users', null], ['https://a.b', null],
  ] as const) assert.equal(routeName('GET', from), to, JSON.stringify(from));
});

test('routes are found in each framework, and only on a router', () => {
  assert.deepEqual(names({
    'fast.ts': `import Fastify from 'fastify';
const f = Fastify();
f.route({ method: ['GET', 'PUT'], url: '/f/:id', handler: async () => 1 });
f.get('/f/opts', { schema: {} }, async () => 1);
const plugin = async (it: any) => { it.get('/skip', 'no handler'); it.server.get('/in', async () => 1); };
const users = async (fastify: any) => { fastify.get('/list', async () => 1); };
f.register(users, { prefix: '/plug' });
`,
    'hono.ts': "import { Hono } from 'hono';\nconst inner = new Hono().get('/a', (c) => c.text('')).patch('/b', (c) => c.text(''));\nconst top = new Hono();\ntop.route('/h', inner);\ntop.all('/any', (c) => c.text(''));\n",
    'koa.js': "const Router = require('@koa/router');\nconst r = new Router({ prefix: '/k' });\nr.get('/one', async (ctx) => {});\nmodule.exports = r;\n",
    'made.ts': "import express from 'express';\nconst things = (db: any) => { const r = express.Router(); r.get('/x', () => db); return r; };\nexport const app = express();\napp.use('/made', things(1));\napp.use('/files', express.static('public'));\napp.use('/admin', (req, res, next) => next());\n",
    'app/(shop)/items/[id]/route.ts': 'export async function GET() {}\nconst save = async () => {};\nexport { save as POST };\nexport const dynamic = 1;\n',
    'pages/api/hello/index.ts': 'export default function handler() {}\n',
    'friends.ts': `const map = new Map<string, () => void>();
map.get('/x');
(map as any).get('/x', () => 1);
declare const cache: any, http: any;
cache.get('/x', () => 1); http.get('/x', () => 1);
class Store { get(key: string, make: () => number) { return make(); } }
new Store().get('/x', () => 1);
const app = new Store(); app.get('/x', () => 1);
declare const router: any;
router.get('/x'); router.get('x', () => 1); router.get('/x', { a: 1 });
`,
  }, 'route'), [
    'ANY /admin', 'ANY /any', 'ANY /api/hello', 'GET /a', 'GET /f/:param', 'GET /f/opts', 'GET /h/a', 'GET /in', 'GET /items/:param', 'GET /k/one', 'GET /list', 'GET /made/x', 'GET /plug/list', 'GET /x', 'PATCH /b', 'PATCH /h/b', 'POST /items/:param', 'PUT /f/:param',
  ]);
});

test('a request is only what a known client sends', () => {
  assert.deepEqual(names({
    'a.ts': `import axios from 'axios';
import ky from 'ky';
import request from 'supertest';
declare const id: string, some: any, options: any, qs: string;
const api = axios.create({ baseURL: '/v1' }), away = axios.create({ baseURL: import.meta.env.WHERE });
fetch('/f', options); fetch(\`/f/\${id}/x\`, { method: 'put' }); fetch('/f', { ...options }); window.fetch('/w');
axios({ url: '/ax', method: 'delete' }); axios.post('/ax', {}); api.get('/users'); api.get('users'); away.get('/far');
ky.get('/ky').json(); $fetch('/nuxt'); new EventSource('/live?after=1'); request(some).get('/test');
some.get('/no'); new Map([['/no', 1]]).get('/no'); some.fetch('/no'); fetch(some); fetch('/v' + id); fetch(\`/items\${qs}\`); fetch('relative');
axios.get('/ax').then((r) => r.data.get('/no'));
`,
    'own.ts': "function fetch(path: string) { return path; }\nfetch('/no');\nexport const load = ({ fetch }: any) => fetch('/svelte');\n",
    'loop.ts': "const api = api.create();\napi.get('/no');\nconst h = wrap(h);\napp.get('/no', h);\n",
    'wrap.ts': "const call = (method: string, route: string) => fetch('/w/' + route, { method });\nexport const one = (id: string) => fetch('/one/' + id);\ncall('PUT', 'a/b'); call('GET', `c/${1 + 1}`); one('7'); const x = 'k' + Math.random(); one(x);\nconst outer = (p: string) => call('GET', p);\nouter('two/levels');\n",
  }, 'request'), [
    'ANY /f', 'ANY /f', 'DELETE /ax', 'GET /ax', 'GET /far', 'GET /ky', 'GET /live', 'GET /nuxt', 'GET /one/7', 'GET /one/:param', 'GET /svelte', 'GET /test', 'GET /v1/users', 'GET /v1/users', 'GET /w', 'GET /w/c/:param', 'POST /ax', 'PUT /f/:param/x', 'PUT /w/a/b',
  ]);
});

test('the best route answers, and a name that is everywhere says nothing', () => {
  const wire = (role: Wire['role'], name: string, from: string, on?: string[]): Wire => ({ role, name, from, line: 1, ...(on && { on }) });
  const to = (request: string, ...routes: string[]) => pair([wire('request', request, 'a#a'), ...routes.map((r) => wire('route', r, `r#${r}`))]).map((e) => e.to!.slice(2));
  assert.deepEqual(to('GET /users/me', 'GET /users/:param', 'GET /users/me'), ['GET /users/me']);
  assert.deepEqual(to('GET /users/7', 'GET /users/:param', 'GET /users/me', 'POST /users/:param'), ['GET /users/:param']);
  assert.deepEqual(to('GET /users/:param', 'GET /users/me'), []);
  assert.deepEqual(to('GET /a', 'ANY /a', 'GET /a'), ['GET /a']);
  assert.deepEqual(to('PUT /a', 'ANY /a', 'GET /a'), ['ANY /a']);
  assert.deepEqual(to('ANY /a', 'POST /a', 'GET /a'), ['POST /a', 'GET /a']);
  assert.deepEqual(to('GET /a/b', 'GET /a'), []);
  const many = (n: number, role: Wire['role'], name: string) => Array.from({ length: n }, (_, i) => wire(role, name, `${role}${i}#f`));
  assert.equal(pair([wire('request', 'GET /health', 'a#a'), ...many(21, 'route', 'GET /health')]).length, 0);
  assert.equal(pair([...many(100, 'request', 'GET /health'), ...many(2, 'route', 'GET /health')]).length, 200);
  assert.equal(pair([...many(300, 'listen', 'x'), ...many(300, 'emit', 'x')]).length, 0);
  assert.equal(pair([...many(300, 'listen', 'x'), ...many(1, 'emit', 'x')]).length, 300);
  assert.deepEqual(pair([wire('request', 'GET /a', 'src/a.ts#a'), wire('route', 'GET /a', 'test/mock.ts#a')]), [], 'a mock is only there for its own test');
});

const bus: Files = {
  'bus.ts': `import { EventEmitter } from 'node:events';
export class Bus extends EventEmitter { save() { this.emit('saved', 1); this.emit('error', 1); } }
export class LoudBus extends Bus {}
export class Cache extends EventEmitter { put() { this.emit('saved'); } }
export const bus = new EventEmitter();
export const other = new EventEmitter();
`,
  'send.ts': "import { bus } from './bus.ts';\nexport const send = () => { bus.emit('sent'); bus.emit('close'); };\nexport const shout = () => window.dispatchEvent(new CustomEvent('app:open'));\nexport const socket = (io: any) => { io.emit('chat'); io.emit('message'); };\nexport const alone = () => bus.emit('unheard');\n",
  'hear.ts': `import { bus, other, Bus, Cache, LoudBus } from './bus.ts';
export function onSaved() {}
export const a = (b: Bus) => b.on('saved', onSaved);
export const b = (l: LoudBus) => l.once('saved', () => 1);
export const c = (x: Cache) => { x.on('error', () => 1); };
export const d = (x: Bus) => { x.on('error', () => 1); x.off('saved', onSaved); };
export const e = () => { bus.on('sent', () => 1); bus.on('close', () => 1); };
export const f = () => { other.on('sent', () => 1); };
export const g = () => { document.addEventListener('app:open', () => 1); };
export const h = (s: any) => { s.on('chat', () => 1); s.on('message', () => 1); s.on('never sent', () => 1); s.on('sent'); };
`,
};
const busLinks = [
  'hear.ts#b listens bus.ts#Bus.save saved', 'hear.ts#d listens bus.ts#Bus.save error', 'hear.ts#e listens send.ts#send sent',
  'hear.ts#g listens send.ts#shout app:open', 'hear.ts#h listens send.ts#socket chat', 'hear.ts#onSaved listens bus.ts#Bus.save saved',
];

test('a listener leads to what sends the event, unless they are known to be different things', () => {
  assert.deepEqual(links(bus), busLinks);
});

test('an update equals a full rebuild, also when neither end imports the other', () => {
  const repo = newRepo({ ...shop, ...bus });
  let { changed: facts, wired } = read(repo);
  assert.deepEqual(lines(wired), [...shopLinks, ...busLinks].sort());
  const step = (what: string, files: Files) => {
    commit(repo, files);
    const next = read(repo, facts), full = read(repo);
    for (const p of next.removed) delete facts[p];
    facts = { ...facts, ...next.changed };
    assert.deepEqual(next.wired, full.wired, what);
    assert.deepEqual(facts, Object.fromEntries(Object.keys(facts).map((p) => [p, full.changed[p]])), what);
    return { reread: Object.keys(next.changed), now: lines(next.wired) };
  };
  assert.deepEqual(step('nothing changed', {}), { reread: [], now: lines(wired) });
  let r = step('a route changes in a file nobody imports', { 'server/app.ts': shop['server/app.ts']!.replace("'/api/users', list", "'/api/people', list") });
  assert.deepEqual(r.reread, ['server/app.ts']);
  assert(!r.now.some((l) => l.includes('#users requests')));
  r = step('and back', { 'server/app.ts': shop['server/app.ts']! });
  assert(r.now.includes(shopLinks[4]));
  r = step('a router is mounted elsewhere', { 'server/app.ts': shop['server/app.ts']!.replace('/api/orders', '/orders') });
  assert(!r.now.some((l) => l.includes('server/orders.ts')));
  step('lines move', { 'server/app.ts': shop['server/app.ts']!, 'server/orders.ts': `\n\n${shop['server/orders.ts']}` });
  r = step('the wrapper changes', { 'web/api.ts': shop['web/api.ts']!.replace("'/api'", "'/v2'") });
  assert.deepEqual(r.reread, ['web/api.ts', 'web/page.ts']);
  assert(!r.now.some((l) => l.includes('#buy')));
  step('a handler is renamed and its users do not follow', { 'server/users.ts': shop['server/users.ts']!.replace('list', 'all') });
  step('the router is deleted', { 'server/orders.ts': null });
  step('the sender is deleted', { 'send.ts': null });
  assert.deepEqual(step('the server is deleted', { 'server/app.ts': null }).now, busLinks.filter((l) => l.includes('bus.ts')));
});

test('a changed handler affects the code that fetches it, in another file', () => {
  const repo = newRepo(shop), base = git(repo, 'rev-parse', 'HEAD').trim();
  const head = commit(repo, { 'server/users.ts': shop['server/users.ts']!.replace('res.json([])', 'res.json({ users: [] })') });
  const p = predict({ repo, base, target: base, head });
  assert.deepEqual(p.affected.map((a) => [a.name, a.steps, a.link]), [['start', 1, undefined], ['users', 1, 'requests'], ['me', 2, 'requests']]);
  // A route that is taken away is still in the landed code.
  const gone = commit(repo, { 'server/app.ts': shop['server/app.ts']!.replace("  app.get('/api/users', list);\n", ''), 'server/users.ts': shop['server/users.ts']!.replace(/.*\n/, '') });
  assert(predict({ repo, base, target: base, head: gone }).affected.some((a) => a.name === 'users'));
});

test('the stored graph follows a route, and agents are told that the link is by name', async (t) => {
  const repo = newRepo(shop), home = realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-home-')));
  const db = openDb(join(home, 'orvyn.db')), file = join(home, 'graph.db');
  const engine = new Engine({ db, home, adapters: { claude: fakeAdapter('claude').adapter, codex: fakeAdapter('codex').adapter } });
  const graph = new Graph({ engine, file });
  t.after(() => { engine.close(); graph.close(); });
  const stored = () => { const d = new DatabaseSync(file, { readOnly: true }); const all = ['graph_edges', 'graph_files', 'graph_state'].map((x) => d.prepare(`SELECT * FROM ${x}`).all().map((r) => JSON.stringify(r)).sort()); d.close(); return all; };
  const wired = () => { const d = new DatabaseSync(file, { readOnly: true }); const all = d.prepare("SELECT from_id || ' ' || kind || ' ' || to_id || ' ' || text AS l FROM graph_edges WHERE kind IN ('requests', 'listens') ORDER BY 1").all().map((r) => r.l); d.close(); return all; };
  await engine.openProject(repo, '', 'true');
  await graph.refresh();
  assert.deepEqual(wired(), shopLinks);

  const tools = graphTools({ graph, db }), agent = {} as never;
  assert.match(await tools.get_impact.run(agent, { id: 'list' }) as string, /function web\/page\.ts#users \(web\/page\.ts:3\) \(by route name\)/);
  assert.match(await tools.get_impact.run(agent, { id: 'list' }) as string, /function server\/app\.ts#start \(server\/app\.ts:5\)\n/);
  assert.match(await tools.query_graph.run(agent, { id: 'list' }) as string, /<- requests web\/page\.ts#users at web\/page\.ts:3 \(by route name\)/);
  const reasons = (await getContext({ graph, db }, { task: 'x', scope: ['server/users.ts'] })).items.map((i) => `${i.name}: ${i.reason}`);
  assert(reasons.includes('users: Requests list (by route name)'), reasons.join('\n'));

  commit(repo, { 'server/app.ts': shop['server/app.ts']!.replace("'/api/users', list", "'/api/people', list") });
  await graph.refresh();
  assert.deepEqual(wired(), shopLinks.filter((l) => !l.includes('#users ')));
  const updated = stored();
  await graph.refresh(true);
  assert.deepEqual(stored(), updated);
});
