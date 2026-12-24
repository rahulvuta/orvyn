import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBrowser, start } from '../src/server/start.ts';
import { recordedAgents, TASKS } from './recorded.ts';

// A folder of its own for the shop and for Orvyn's data, so nothing of yours is read or written. Gone however the demo ends.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'orvyn-demo-')));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));

let close = async () => {};
let quitting = false;
const quit = async (code = 0) => {
  if (quitting) return;
  quitting = true;
  await close().catch((e) => console.error(e));
  process.exit(code);
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void quit());
const fail = (e: Error) => { console.error(`The demo could not run: ${e.message}`); void quit(1); };

const freePort = () => new Promise<number>((ok, no) => {
  const probe = createServer().on('error', no).listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => ok(port));
  });
});

try {
  const shop = join(root, 'shop');
  execFileSync(join(import.meta.dirname, 'new-shop.sh'), [shop], { stdio: ['ignore', 'ignore', 'inherit'] });
  const port = await freePort();
  let started = false;
  const service = start({
    // ORVYN_DEMO_PACE shortens the recordings' pauses for the test.
    home: join(root, 'home'), port, adapters: recordedAgents(Number(process.env.ORVYN_DEMO_PACE ?? 1)), demo: true,
    // The agents wait for someone to watch.
    watched: () => {
      if (started) return;
      started = true;
      void (async () => {
        for (const provider of ['claude', 'codex'] as const) await service.engine.createAgent({ provider, model: 'Recorded', task: TASKS[provider], role: service.team.roles.current('worker') });
      })().catch(fail);
    },
  });
  close = service.close;
  // There is no second model here to review with.
  await service.team.reviews.routes('POST', ['reviewer'], { role: null });
  await service.engine.openProject(shop, '', 'npm test');
  service.server.on('error', fail).listen(port, '127.0.0.1', () => {
    console.log(`The Orvyn demo is running. Open:\n${service.link}\nThe two agents start when the page is open. Press Ctrl-C to end the demo and delete its temporary folder.`);
    openBrowser(service.link);
  });
} catch (e) { fail(e as Error); }
