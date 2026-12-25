import { homedir, setPriority } from 'node:os';
import { join } from 'node:path';
import { claude } from './adapters/claude.ts';
import { codex } from './adapters/codex.ts';
import { openBrowser, start } from './start.ts';

const home = process.env.ORVYN_HOME ?? join(homedir(), '.orvyn');
const port = Number(process.env.ORVYN_PORT ?? 4317);

const { server, link, close } = start({ home, port, adapters: { claude, codex } });

const quit = async () => { await close(); process.exit(0); };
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
  console.log(`Orvyn is running. Open:\n${link}`);
  openBrowser(link);
  // Agents, their tests and Orvyn's own checks inherit this: they use what is free, and the app you work in goes first. The browser has started by now, so it does not.
  try { setPriority(10); } catch { /* it runs as before */ }
});
