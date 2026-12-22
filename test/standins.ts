import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Import this first: the adapters copy the environment when they load.
export const KEY = 'value-of-the-key-9f2c';
const scratch = mkdtempSync(join(tmpdir(), 'orvyn-outside-'));
export const LOG = join(scratch, 'log');
export const SUMS_LOG = join(scratch, 'sums');
Object.assign(process.env, { PATH: `${join(import.meta.dirname, 'bin')}:${process.env.PATH}`, SUMS_KEY: KEY, SUMS_PRIVATE: 'not for the server', STANDIN_LOG: LOG, SUMS_LOG });
delete process.env.SUMS_ABSENT;
