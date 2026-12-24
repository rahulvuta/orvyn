import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Provider } from '../shared/types.ts';
import { activityRoutes } from './activity.ts';
import type { Adapter } from './adapters/adapter.ts';
import { contextRoutes, giveContext } from './context.ts';
import { openDb } from './db.ts';
import { Collisions } from './collisions.ts';
import { Engine } from './engine.ts';
import { githubRoutes } from './github.ts';
import { Graph } from './graph.ts';
import { graphTools } from './graph-tools.ts';
import { Guests } from './guests.ts';
import { createServer } from './http.ts';
import { Impacts } from './impacts.ts';
import { Previews } from './previews.ts';
import { Queue } from './queue.ts';
import { reportRoutes } from './report.ts';
import { createTeam } from './team.ts';
import { Titles } from './titles.ts';
import { usageRoutes } from './usage.ts';

/** In the demo, edits are compared soon, so that nobody watching wonders whether anything happens. */
const DEMO_COLLIDE_MS = 1500;
/** The demo must not run the user's claude or codex, or show their sessions. */
const NO_SESSIONS = { list: async () => ({ sessions: [], more: false }), history: async () => ({ lines: [], truncated: false }) };
const noPrograms = async () => { throw new Error('This is the demo. Run Orvyn with npm start to connect your own sessions.'); };

export const openBrowser = (link: string) => {
  if (!process.env.ORVYN_NO_OPEN) spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [link], { stdio: 'ignore' }).on('error', () => {});
};

/** Puts the whole service together on one data folder. Whoever calls it listens on `port` and decides when to `close`. */
export function start({ home, port, adapters, demo, watched }: { home: string; port: number; adapters: Record<Provider, Adapter>; /** Recorded agents: see demo/main.ts. */ demo?: boolean; /** Called when a browser starts watching. */ watched?: () => void }) {
  const key = randomBytes(32).toString('hex');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  // Two Orvyns on the same data would disconnect each other's agents. The system drops this lock however the process ends.
  const lock = new DatabaseSync(join(home, 'lock'));
  try { lock.exec('BEGIN EXCLUSIVE'); } catch {
    console.error('Orvyn is already running. Use its window, or stop it first.');
    process.exit(1);
  }

  const db = openDb(join(home, 'orvyn.db'));
  const engine = new Engine({ db, home, adapters });
  engine.demo = !!demo;
  const queue = new Queue({ engine, db, home });
  const graph = new Graph({ engine, file: join(home, 'graph.db') });
  giveContext({ engine, graph, db });
  const impacts = new Impacts({ engine, db, queue, graph: graph.file });
  const previews = new Previews({ engine, db, home, queue, impacts });
  new Collisions({ engine, db, impacts, previews, wait: demo ? DEMO_COLLIDE_MS : undefined });
  const url = `http://127.0.0.1:${port}/mcp`, tools = graphTools({ graph, db });
  const team = createTeam({ engine, db, adapters, url, graph, tools });
  const guests = new Guests({ engine, db, home, url, tools, run: demo ? noPrograms : undefined });
  const titles = new Titles({ engine, db, adapters });
  const server = createServer({ engine, adapters, key, port: () => port, web: join(import.meta.dirname, '../../dist/web'), routes: [queue.routes, reportRoutes({ db, engine, home }), impacts.routes, graph.routes, contextRoutes(db), activityRoutes({ engine, db }), githubRoutes({ engine }), usageRoutes({ engine, db, adapters }), titles.routes, guests.routes, ...team.routes], team, guests, watched, readers: demo ? { claude: NO_SESSIONS, codex: NO_SESSIONS } : undefined });

  const close = async () => { engine.close(); await Promise.all([graph.close(), impacts.close(), previews.close(), queue.close()]); lock.close(); };
  return { engine, team, server, link: `http://127.0.0.1:${port}/?key=${key}`, close };
}
