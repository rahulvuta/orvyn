import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { activityRoutes } from './activity.ts';
import { claude } from './adapters/claude.ts';
import { codex } from './adapters/codex.ts';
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
import { createTeam } from './team.ts';
import { Titles } from './titles.ts';
import { usageRoutes } from './usage.ts';

const home = process.env.ORVYN_HOME ?? join(homedir(), '.orvyn');
const port = Number(process.env.ORVYN_PORT ?? 4317);
const key = randomBytes(32).toString('hex');
const adapters = { claude, codex };

mkdirSync(home, { recursive: true, mode: 0o700 });
// Two Orvyns on the same data would disconnect each other's agents. The system drops this lock however the process ends.
const lock = new DatabaseSync(join(home, 'lock'));
try { lock.exec('BEGIN EXCLUSIVE'); } catch {
  console.error('Orvyn is already running. Use its window, or stop it first.');
  process.exit(1);
}

const db = openDb(join(home, 'orvyn.db'));
const engine = new Engine({ db, home, adapters });
const queue = new Queue({ engine, db, home });
const graph = new Graph({ engine, file: join(home, 'graph.db') });
giveContext({ engine, graph, db });
const impacts = new Impacts({ engine, db, queue, graph: graph.file });
const previews = new Previews({ engine, db, home, queue, impacts });
new Collisions({ engine, db, impacts, previews });
const url = `http://127.0.0.1:${port}/mcp`, tools = graphTools({ graph, db });
const team = createTeam({ engine, db, adapters, url, graph, tools });
const guests = new Guests({ engine, db, home, url, tools });
const titles = new Titles({ engine, db, adapters });
const server = createServer({ engine, adapters, key, port: () => port, web: join(import.meta.dirname, '../../dist/web'), routes: [queue.routes, impacts.routes, graph.routes, contextRoutes(db), activityRoutes({ engine, db }), githubRoutes({ engine }), usageRoutes({ engine, db, adapters }), titles.routes, guests.routes, ...team.routes], team, guests });

const quit = async () => { engine.close(); await Promise.all([graph.close(), impacts.close(), previews.close(), queue.close()]); lock.close(); process.exit(0); };
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
process.on('SIGHUP', quit); // the terminal window was closed
// The Mac app holds this open. The system closes it however the app ends, also in a crash.
if (process.argv.includes('--stop-with-stdin')) process.stdin.on('end', quit).resume();

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${port} is taken. Set ORVYN_PORT to another number.` : e.message);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  const link = `http://127.0.0.1:${port}/?key=${key}`;
  console.log(`Orvyn is running. Open:\n${link}`);
  if (!process.env.ORVYN_NO_OPEN) spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [link], { stdio: 'ignore' }).on('error', () => {});
});
