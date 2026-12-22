import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('Ctrl-C, a stop request and a closed terminal window all shut Orvyn down cleanly', async (t) => {
  await Promise.all((['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map(async (signal, i) => {
    const home = mkdtempSync(join(tmpdir(), 'orvyn-'));
    const port = 20_000 + (process.pid % 10_000) * 3 + i;
    const orvyn = spawn(process.execPath, [join(import.meta.dirname, '../src/server/main.ts')], { env: { ...process.env, ORVYN_HOME: home, ORVYN_PORT: String(port), ORVYN_NO_OPEN: '1' } });
    t.after(() => { orvyn.kill('SIGKILL'); rmSync(home, { recursive: true, force: true }); });
    await once(orvyn.stdout, 'data'); // the opening link
    orvyn.kill(signal);
    // Its own exit means it stopped its agents and checks first. Dying from the signal would leave them running.
    assert.deepEqual(await once(orvyn, 'exit'), [0, null], signal);
  }));
});

test('the service stops cleanly when the Mac app that started it is gone', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'orvyn-'));
  const port = 20_000 + (process.pid % 10_000) * 3 + 3;
  const orvyn = spawn(process.execPath, [join(import.meta.dirname, '../src/server/main.ts'), '--stop-with-stdin'], { env: { ...process.env, ORVYN_HOME: home, ORVYN_PORT: String(port), ORVYN_NO_OPEN: '1' } });
  t.after(() => { orvyn.kill('SIGKILL'); rmSync(home, { recursive: true, force: true }); });
  await once(orvyn.stdout, 'data');
  orvyn.stdin.end(); // what the system does when the app dies
  assert.deepEqual(await once(orvyn, 'exit', { signal: AbortSignal.timeout(8000) }), [0, null]);
});
