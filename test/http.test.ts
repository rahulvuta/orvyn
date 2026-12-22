import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { openDb } from '../src/server/db.ts';
import { Engine } from '../src/server/engine.ts';
import { createServer } from '../src/server/http.ts';
import { tempRepo } from '../spikes/shared.ts';
import { fakeAdapter } from './fake.ts';

const home = mkdtempSync(join(tmpdir(), 'orvyn-home-'));
const claude = fakeAdapter('claude');
const adapters = { claude: claude.adapter, codex: fakeAdapter('codex').adapter };
const engine = new Engine({ db: openDb(':memory:'), home, adapters });
let port = 0;
const server = createServer({ engine, adapters, key: 'k'.repeat(64), port: () => port, web: join(home, 'none') });
await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
port = (server.address() as AddressInfo).port;
after(() => { server.closeAllConnections(); server.close(); });

const good = () => ({ host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie: `orvyn_${port}=${'k'.repeat(64)}` });
// node:http, because fetch refuses to set Host and Origin
const call = (method: string, path: string, headers: http.OutgoingHttpHeaders, body?: unknown) => new Promise<{ status: number; body: any; headers: http.IncomingHttpHeaders }>((ok, fail) => {
  const req = http.request({ host: '127.0.0.1', port, method, path, headers, setHost: false }, (res) => {
    let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => ok({ status: res.statusCode!, body: s ? JSON.parse(s) : null, headers: res.headers }));
  });
  req.on('error', fail); req.end(body === undefined ? undefined : JSON.stringify(body));
});

test('requests need the right key, host and origin', async () => {
  assert.equal((await call('GET', '/api/state', good())).status, 200);
  const { origin, ...noOrigin } = good();
  assert.equal((await call('GET', '/api/state', noOrigin)).status, 200, 'browsers omit Origin on plain GETs');
  assert.equal((await call('POST', '/api/project', noOrigin, {})).status, 403);
  assert.equal((await call('GET', '/api/state', { ...good(), host: `evil.test:${port}` })).status, 403);
  assert.equal((await call('GET', '/api/state', { ...good(), host: `localhost:${port}` })).status, 403);
  for (const bad of ['http://evil.test', 'null', `http://localhost:${port}`, `http://127.0.0.1:${port + 1}`]) assert.equal((await call('POST', '/api/project', { ...good(), origin: bad }, {})).status, 403, bad);
  for (const cookie of ['', `orvyn_${port}=wrong`, `orvyn_${port}=${'x'.repeat(64)}`]) assert.equal((await call('GET', '/api/state', { ...good(), cookie })).status, 401);
  assert.equal((await call('GET', '/?key=wrong', { host: good().host })).status, 401);
});

test('the opening link swaps the key for a cookie scripts cannot read', async () => {
  const r = await call('GET', `/?key=${'k'.repeat(64)}`, { host: good().host });
  assert.equal(r.status, 303);
  assert.equal(r.headers.location, '/');
  assert.match(String(r.headers['set-cookie']), /HttpOnly; SameSite=Strict/);
});

test('bad input gets a plain explanation', async () => {
  const post = (path: string, body: unknown) => call('POST', path, good(), body);
  assert.match((await post('/api/project', { path: '/nope', setupCommand: '', checkCommand: '' })).body.error, /exists/);
  assert.match((await post('/api/project', { path: home, setupCommand: '', checkCommand: '' })).body.error, /not a Git repository/);
  assert.match((await post('/api/agents', { provider: 'other' })).body.error, /Claude or Codex/);
  assert.match((await post('/api/agents', { provider: 'claude', model: 'fake-model', task: 'x' })).body.error, /from the list/);
  assert.equal((await post('/api/agents/none/stop', {})).status, 400);
  assert.equal((await post('/api/nothing', {})).status, 404);
});

test('the live stream resumes after the last event a browser saw', async () => {
  await engine.openProject(realpathSync(tempRepo({ 'a.txt': 'a' })), '');
  const id = await engine.createAgent({ provider: 'claude', model: 'm', task: 'first' });
  while (!claude.opened[0]?.sent.length) await new Promise((r) => setTimeout(r, 10));
  const seen = (await engine.state()).lastEvent;
  claude.opened[0].o.onEvent({ type: 'text', text: 'missed this' });
  const got = await new Promise<string>((ok) => {
    http.get({ host: '127.0.0.1', port, path: '/api/events?after=0', headers: { ...good(), 'last-event-id': String(seen) } }, (res) => {
      let s = '';
      res.on('data', (d) => { s += d; if (s.includes('live now')) { res.destroy(); ok(s); } else if (s.includes('missed this')) claude.opened[0].o.onEvent({ type: 'text', text: 'live now' }); });
    });
  });
  const ids = [...got.matchAll(/^id: (\d+)/gm)].map((m) => Number(m[1]));
  assert.deepEqual(ids, [seen + 1, seen + 2]);
  engine.stop(id);
});
