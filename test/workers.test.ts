import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { startJob } from '../src/server/workers.ts';

test('a job can be stopped while it still loads, without taking the service down', async () => {
  // So many exports that Node is sure to be in the middle of listing them.
  const dir = mkdtempSync(join(tmpdir(), 'orvyn-job-'));
  writeFileSync(join(dir, 'big.cjs'), Array.from({ length: 30_000 }, (_, i) => `exports.name${i}=1;`).join('\n'));
  writeFileSync(join(dir, 'job.mjs'), "import './big.cjs';\nimport { parentPort } from 'node:worker_threads';\nparentPort.postMessage('loaded');\nfor (;;) {}\n");
  await Promise.all([60, 120, 180].map(async (ms) => {
    const job = startJob(pathToFileURL(join(dir, 'job.mjs')), null, () => {});
    const stopped = assert.rejects(job.done, /was stopped/);
    await new Promise((ok) => setTimeout(ok, ms));
    await job.stop();
    await stopped;
  }));
});
