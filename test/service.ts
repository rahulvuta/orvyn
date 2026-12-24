import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Status } from '../src/shared/types.ts';
import { giveContext } from '../src/server/context.ts';
import { openDb } from '../src/server/db.ts';
import { Collisions } from '../src/server/collisions.ts';
import { Engine } from '../src/server/engine.ts';
import { Graph } from '../src/server/graph.ts';
import { graphTools } from '../src/server/graph-tools.ts';
import { Guests } from '../src/server/guests.ts';
import { createServer } from '../src/server/http.ts';
import { Impacts } from '../src/server/impacts.ts';
import { Previews } from '../src/server/previews.ts';
import { Queue } from '../src/server/queue.ts';
import { reportRoutes } from '../src/server/report.ts';
import { claude } from '../src/server/adapters/claude.ts';
import { codex } from '../src/server/adapters/codex.ts';
import { createTeam } from '../src/server/team.ts';
import { usageRoutes } from '../src/server/usage.ts';
import { tempRepo } from '../spikes/shared.ts';
import { fakeAdapter } from './fake.ts';

export const until = async (what: string, ok: () => unknown) => {
  // Long, for a machine that is busy with other tests. It only bounds what would never happen.
  for (let i = 0; i < 3000; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error(`timed out waiting for ${what}`);
};
export const settle = () => new Promise((r) => setTimeout(r, 150));
const servers: http.Server[] = [];
after(() => { for (const s of servers) { s.closeAllConnections(); s.close(); } });

export const newShop = () => { const path = join(realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-shop-'))), 'shop'); execFileSync(join(import.meta.dirname, '../demo/new-shop.sh'), [path]); return path; };

/** The whole service with scripted providers. Tools are called over HTTP, as a real agent does. */
export async function setup(o: { patience?: number; reviews?: boolean; check?: string; shop?: boolean; impact?: boolean; /** How long edits are gathered before overlaps are looked for. */ collide?: number; /** The real adapters, which find the programs in test/bin if those come first on PATH. */ adapters?: boolean; /** Stands in for running claude and codex when connecting outside sessions. */ cli?: (command: string, args: string[]) => Promise<string> } = {}) {
  const repo = o.shop ? newShop() : realpathSync(tempRepo({ 'a.ts': 'one\ntwo\nthree\n', 'gone.ts': 'old\n' }));
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-home-')));
  const db = openDb(join(home, 'orvyn.db'));
  const fakes = { claude: fakeAdapter('claude'), codex: fakeAdapter('codex') };
  const adapters = o.adapters ? { claude, codex } : { claude: fakes.claude.adapter, codex: fakes.codex.adapter };
  let port = 0;
  const wait = http.createServer();
  await new Promise<void>((ok) => wait.listen(0, '127.0.0.1', ok));
  port = (wait.address() as AddressInfo).port;
  await new Promise((ok) => wait.close(ok));
  const url = `http://127.0.0.1:${port}/mcp`;
  const start = () => {
    const engine = new Engine({ db, home, adapters });
    const queue = new Queue({ engine, db, home });
    const graph = new Graph({ engine, file: join(home, 'graph.db') });
    after(() => graph.close());
    giveContext({ engine, graph, db });
    const impacts = o.impact ? new Impacts({ engine, db, queue, graph: graph.file }) : null;
    after(() => impacts?.close());
    const previews = impacts ? new Previews({ engine, db, home, queue, impacts }) : undefined;
    after(() => previews?.close());
    if (impacts) new Collisions({ engine, db, impacts, previews, wait: o.collide });
    const team = createTeam({ engine, db, adapters, url, patience: o.patience, graph, tools: graphTools({ graph, db }) });
    return { engine, team, queue, graph, impacts, previews };
  };
  const { engine, team, queue, graph, impacts, previews } = start();
  const guests = new Guests({ engine, db, home, url, tools: graphTools({ graph, db }), run: o.cli ?? (async () => { throw Object.assign(new Error('not installed'), { code: 'ENOENT' }); }) });
  const server = createServer({ engine, adapters, key: 'k', port: () => port, web: join(home, 'none'), team, guests, routes: [...team.routes, reportRoutes({ db, engine, home }), guests.routes, usageRoutes({ engine, db, adapters })] });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
  if (!o.reviews) await team.reviews.routes('POST', ['reviewer'], { role: null });
  await engine.openProject(repo, '', o.check ?? '');

  const sessions = (id: string) => [...fakes.claude.opened, ...fakes.codex.opened].filter((s) => s.o.cwd === engine.agent(id).worktree);
  const session = (id: string) => sessions(id).at(-1)!;
  const sent = (id: string) => sessions(id).flatMap((s) => s.sent);
  const heard = (id: string, n: number) => until(`delivery ${n}`, () => sent(id).length >= n);
  const status = (id: string, s: Status) => until(`${s}, it is ${engine.agent(id).status}`, () => engine.agent(id).status === s);
  const finish = (id: string) => session(id).o.onEvent({ type: 'turn_ended', outcome: 'completed' });
  const add = async (provider: 'claude' | 'codex', role = 'worker') => {
    const id = await engine.createAgent({ provider, model: 'm', task: 'do it', role: team.roles.current(role) });
    await heard(id, 1);
    return id;
  };
  const connect = async (token: string) => {
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    return client;
  };
  const token = (id: string) => session(id).o.mcp!.token;
  const call = async (id: string, name: string, args: object) => {
    const client = await connect(token(id));
    const r = await client.callTool({ name, arguments: args as Record<string, unknown> });
    await client.close();
    return { ok: !r.isError, text: (r.content as { text: string }[])[0].text };
  };
  const write = (id: string, body: string, file = 'a.ts') => writeFileSync(join(engine.agent(id).worktree!, file), body);
  const change = async () => (await engine.state()).changes.at(-1)!;
  const reviewerOf = async () => { await until('a reviewer', () => engine.agents().some((a) => a.role === 'Reviewer')); const id = engine.agents().find((a) => a.role === 'Reviewer')!.id; await heard(id, 1); return id; };
  return { repo, home, server, guests, db, engine, team, queue, graph, impacts, previews, start, url, port: () => port, fakes, add, call, connect, token, write, finish, sent, heard, status, session, change, reviewerOf };
}
