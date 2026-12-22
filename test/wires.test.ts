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
import { predict, uses } from '../src/server/impact.ts';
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
  const repo = newRepo({ ...shop, ...bus, ...inline });
  let { changed: facts, wired } = read(repo);
  assert.deepEqual(lines(wired), [...shopLinks, ...busLinks, ...inlineLinks].sort());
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
  assert(!r.now.some((l) => l.startsWith('web/page.ts#users ')));
  r = step('and back', { 'server/app.ts': shop['server/app.ts']! });
  assert(r.now.includes(shopLinks[4]));
  r = step('a router is mounted elsewhere', { 'server/app.ts': shop['server/app.ts']!.replace('/api/orders', '/orders') });
  assert(!r.now.some((l) => l.includes('server/orders.ts')));
  r = step('a handler written in place moves to another path', { 'server.js': inline['server.js']!.replace("get('/v1.0/items', (req, res) => {", "get('/v3', (req, res) => {") });
  assert(r.now.includes('client.js#items requests server.js#GET /v1.0/items GET /v1.0/items'), 'the second of that name is now the only one');
  r = step('what makes the router changes in another file', { 'made.ts': "import express from 'express';\nexport const thing = express();\n", 'uses.ts': "import { thing } from './made.ts';\nthing.get('/thing', () => 1);\nexport const ask = () => fetch('/thing');\n" });
  assert(r.now.includes('uses.ts#ask requests uses.ts#GET /thing GET /thing'));
  r = step('and it is no router any more', { 'made.ts': 'export const thing = new Map<string, unknown>();\n' });
  assert(r.reread.includes('uses.ts') && !r.now.some((l) => l.startsWith('uses.ts')));
  assert(!facts['uses.ts'].nodes.some((n) => n.name === 'GET /thing'));
  step('lines move', { 'server/app.ts': shop['server/app.ts']!, 'server/orders.ts': `\n\n${shop['server/orders.ts']}` });
  r = step('the wrapper changes', { 'web/api.ts': shop['web/api.ts']!.replace("'/api'", "'/v2'") });
  assert.deepEqual(r.reread, ['web/api.ts', 'web/page.ts']);
  assert(!r.now.some((l) => l.includes('#buy')));
  step('a handler is renamed and its users do not follow', { 'server/users.ts': shop['server/users.ts']!.replace('list', 'all') });
  step('the router is deleted', { 'server/orders.ts': null });
  step('the sender is deleted', { 'send.ts': null });
  assert.deepEqual(step('the server is deleted', { 'server/app.ts': null }).now, [...busLinks.filter((l) => l.includes('bus.ts')), ...r.now.filter((l) => l.startsWith('client.js'))].sort());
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

const inline: Files = {
  'server.js': `const express = require('express');
const ctrl = require('./ctrl.js');
const { helper } = require('./helper.js');
const app = express();
const FEE = 5;
app.get('/v1.0/users', ctrl.list);
app.get('/v1.0/items', (req, res) => {
  res.json(helper());
});
app.post('/v1.0/items', (req, res, next) => next(), ctrl.wrap(async (req, res) => {
  res.json(FEE);
}));
app.get('/v1.0/items', (req, res) => res.json(2));
app.route({ method: ['PUT', 'PATCH'], url: '/v1.0/both/:id', handler(req, res) { res.json(3); } });
app.get('/named', (req, res, next) => { next(); }, ctrl.list);
app.get('/files/a.json', (req, res) => res.json(4));
module.exports = function (extra) { extra.get('/kept', () => 1); extra.app.get('/kept', () => 1); };
`,
  'ctrl.js': 'exports.list = (req, res) => { res.json([]); };\nexports.wrap = (fn) => fn;\n',
  'helper.js': 'exports.helper = () => 1;\n',
  'hono.ts': `import { Hono } from 'hono';
export const chain = new Hono()
  .get('/one', (c) => c.text('1'))
  .get('/two', (c) => c.text('2'));
`,
  'client.js': `export const users = () => fetch('/v1.0/users');
export const items = () => fetch('/v1.0/items');
export const add = () => fetch('/v1.0/items', { method: 'POST' });
export const both = (id) => fetch('/v1.0/both/' + id, { method: 'PATCH' });
export const named = () => fetch('/named');
export const kept = () => fetch('/kept');
export const file = () => fetch('/files/a.json');
export const one = () => fetch('/one');
export const two = () => fetch('/two');
`,
};
const inlineLinks = [
  'client.js#add requests server.js#POST /v1.0/items POST /v1.0/items', 'client.js#both requests server.js#PUT,PATCH /v1.0/both/:param PATCH /v1.0/both/:param',
  'client.js#file requests server.js#GET /files/a.json GET /files/a.json', 'client.js#items requests server.js#GET /v1.0/items (2) GET /v1.0/items', 'client.js#items requests server.js#GET /v1.0/items GET /v1.0/items',
  'client.js#kept requests server.js#default GET /kept', 'client.js#named requests ctrl.js#list GET /named', 'client.js#named requests server.js#GET /named GET /named',
  'client.js#one requests hono.ts#GET /one GET /one', 'client.js#two requests hono.ts#GET /two GET /two', 'client.js#users requests ctrl.js#list GET /v1.0/users',
];

test('a handler written in place is a node of its own, named by its route', () => {
  const { changed, wired } = read(newRepo(inline));
  assert.deepEqual(lines(wired), inlineLinks);
  assert.deepEqual(changed['server.js'].nodes.slice(1).map((n) => [n.kind, n.name, n.line, n.endLine, n.signature, n.exported]), [
    ['function', 'default', 17, 17, 'module.exports = function (extra)', true],
    ['function', 'GET /v1.0/items', 7, 9, "app.get('/v1.0/items', (req, res) =>", false],
    ['function', 'POST /v1.0/items', 10, 12, "app.post('/v1.0/items', (req, res, next) =>", false],
    ['function', 'GET /v1.0/items (2)', 13, 13, "app.get('/v1.0/items', (req, res) =>", false],
    ['function', 'PUT,PATCH /v1.0/both/:param', 14, 14, "app.route({ method: ['PUT', 'PATCH'], url: '/v1.0/both/:id', handler(req, res)", false],
    ['function', 'GET /named', 15, 15, "app.get('/named', (req, res, next) =>", false],
    ['function', 'GET /files/a.json', 16, 16, "app.get('/files/a.json', (req, res) =>", false],
  ]);
  assert.deepEqual(changed['hono.ts'].nodes.slice(2).map((n) => [n.name, n.line, n.endLine, n.signature]), [['GET /two', 4, 4, "get('/two', (c) =>"], ['GET /one', 3, 3, "get('/one', (c) =>"]]);
  assert.deepEqual(changed['server.js'].edges.filter((e) => e.kind !== 'imports' && e.to).map((e) => `${e.from} ${e.kind} ${e.to}`), [
    'server.js uses ctrl.js#list', 'server.js#GET /v1.0/items calls helper.js#helper', 'server.js#POST /v1.0/items calls ctrl.js#wrap', 'server.js#GET /named uses ctrl.js#list',
  ]);
});

test('an edited handler reaches only what requests it, and a moved route is a removed one', () => {
  const repo = newRepo(inline), base = git(repo, 'rev-parse', 'HEAD').trim();
  const reach = (file: string, from: string, to: string) => {
    git(repo, 'reset', '-q', '--hard', base);
    assert(inline[file]!.includes(from));
    const p = predict({ repo, base, target: base, head: commit(repo, { [file]: inline[file]!.replace(from, to) }) });
    return [p.changes.map((c) => `${c.change} ${c.name}`), p.affected.map((a) => a.name), p.uncertain];
  };
  assert.deepEqual(reach('server.js', 'res.json(helper())', 'res.json([helper()])'), [['body GET /v1.0/items'], ['items'], []]);
  assert.deepEqual(reach('server.js', 'res.json(4)', 'res.json(5)'), [['body GET /files/a.json'], ['file'], []], '"json" is not the name of a method that changed');
  assert.deepEqual(reach('server.js', 'next(); }', 'next(1); }'), [['body GET /named'], ['named'], []]);
  assert.deepEqual(reach('server.js', 'FEE = 5', 'FEE = 6'), [['body POST /v1.0/items'], ['add'], []]);
  assert.deepEqual(reach('server.js', "app.post('/v1.0/items'", "app.post('/v2/items'"), [['removed POST /v1.0/items', 'added POST /v2/items'], ['add'], []]);
  assert.deepEqual(reach('server.js', "['PUT', 'PATCH']", "'PUT'"), [['removed PUT,PATCH /v1.0/both/:param', 'added PUT /v1.0/both/:param'], ['both'], []]);
  assert.deepEqual(reach('helper.js', '() => 1', '() => 2'), [['body helper'], ['GET /v1.0/items', 'items'], []]);
  assert.deepEqual(reach('hono.ts', "text('1')", "text('one')")[1], ['one']);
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
  assert.match(await tools.get_impact.run(agent, { id: 'list' }) as string, /function server\/app\.ts#start \(server\/app\.ts:7\)\n/);
  assert.match(await tools.query_graph.run(agent, { id: 'list' }) as string, /<- requests web\/page\.ts#users at web\/page\.ts:3 \(by route name\)/);
  const reasons = (await getContext({ graph, db }, { task: 'x', scope: ['server/users.ts'] })).items.map((i) => `${i.name}: ${i.reason}`);
  assert(reasons.includes('users: Requests list (by route name)'), reasons.join('\n'));

  commit(repo, { 'v.ts': "import express from 'express';\nconst app = express();\napp.get('/v1.0/x', () => 1);\nexport const ask = () => fetch('/v1.0/x');\n" });
  await graph.refresh();
  for (const id of ['v.ts#GET /v1.0/x', 'GET /v1.0/x']) assert.match(await tools.query_graph.run(agent, { id }) as string, /function v\.ts#GET \/v1\.0\/x \(v\.ts:3\)\n\napp\.get[^]*<- requests v\.ts#ask at v\.ts:4/);
  assert.deepEqual(graph.view({ open: ['v.ts'], files: true }).edges.filter((e) => e.from.startsWith('v.ts')), [{ from: 'v.ts#ask', to: 'v.ts#GET /v1.0/x', kinds: ['requests'], count: 1 }]);
  assert.deepEqual(graph.view({ open: [], focus: 'v.ts#GET /v1.0/x' }).nodes.map((n) => n.name), ['GET /v1.0/x', 'ask']);
  commit(repo, { 'v.ts': null });
  await graph.refresh();

  commit(repo, { 'server/app.ts': shop['server/app.ts']!.replace("'/api/users', list", "'/api/people', list") });
  await graph.refresh();
  assert.deepEqual(wired(), shopLinks.filter((l) => !l.includes('#users ')));
  const updated = stored();
  await graph.refresh(true);
  assert.deepEqual(stored(), updated);
});

test('a page in TypeScript is linked to its route in Python, and follows it when only one side changes', () => {
  const api = "from fastapi import FastAPI\n\napp = FastAPI()\n\n\n@app.get('/api/users/{id}')\ndef user(id: int):\n    return find(id)\n\n\ndef find(id):\n    return id\n";
  const repo = newRepo({ 'api/app.py': api, 'web/page.ts': 'export const load = (id: string) => fetch(`/api/users/${id}`);\n' });
  const before = read(repo);
  assert.deepEqual(lines(before.wired), ['web/page.ts#load requests api/app.py#user GET /api/users/:param']);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const head = commit(repo, { 'api/app.py': api.replace('    return id\n', '    return id + 1\n') });
  assert.deepEqual(predict({ repo, base, target: base, head }).affected.map((a) => [a.name, a.steps]), [['user', 1], ['load', 2]]);
  assert.deepEqual(lines(read(repo, before.changed).wired), lines(read(repo).wired));
  commit(repo, { 'web/page.ts': 'export const load = () => fetch("/api/other");\n' });
  assert.deepEqual(read(repo, before.changed).wired, []);
});

test('a route whose address changes breaks what still requests it, though its handler stays the same', () => {
  const app = (path: string) => `import express from 'express';\nimport { list, one } from './users.ts';\nconst app = express();\napp.get('${path}', list);\napp.get('/users/:id', one);\n`;
  const files: Files = {
    'app.ts': app('/users'),
    'users.ts': 'export function list(req: any, res: any) { res.json([]); }\nexport function one(req: any, res: any) { res.json(1); }\n',
    'page.ts': "export const load = () => fetch('/users');\nexport const show = () => load();\nexport const user = (id: string) => fetch(`/users/${id}`);\n",
  };
  const repo = newRepo(files), base = git(repo, 'rev-parse', 'HEAD').trim();
  const after = (more: Files) => { git(repo, 'reset', '-q', '--hard', base); return predict({ repo, base, target: base, head: commit(repo, more) }); };
  const moved = after({ 'app.ts': app('/people') });
  assert.deepEqual(moved.changes.map((c) => [c.name, c.change, c.file]), [['GET /users', 'removed', 'users.ts']]);
  assert.deepEqual(moved.affected.map((a) => [a.name, a.steps, a.risk, a.usedAt, a.link]), [['load', 1, 'break', 1, 'requests'], ['show', 2, 'behavior', undefined, 'requests']], 'the other route is not involved');
  const both = after({ 'app.ts': app('/people'), 'page.ts': files['page.ts']!.replace("'/users'", "'/people'") });
  assert.deepEqual(both.affected.filter((a) => a.link).map((a) => a.name), [], 'nobody asks for the old address any more');

  // It landed while another change was still asking for the old address.
  git(repo, 'reset', '-q', '--hard', base);
  const target = commit(repo, { 'app.ts': app('/people') });
  git(repo, 'reset', '-q', '--hard', base);
  const head = commit(repo, { 'late.ts': "export const late = () => fetch('/users');\n" });
  const { relies } = predict({ repo, base, target, head });
  assert.deepEqual([relies.changes.map((c) => c.name), relies.affected.map((a) => a.name)], [['GET /users'], ['late']]);
  const { a } = uses({ repo, ids: ['users.ts#GET /users'], work: [{ agent: 'a', base, head }] });
  assert.deepEqual(a.map((u) => [u.how, u.file]), [['uses', 'late.ts']]);
});
