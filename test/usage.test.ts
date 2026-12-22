import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { claudeLimits } from '../src/server/adapters/claude.ts';
import { codex, codexLimits } from '../src/server/adapters/codex.ts';
import type { AgentUsage, Limits } from '../src/shared/types.ts';
import { setup } from './service.ts';

/** Puts a scripted `codex` first on the path, which answers one method. */
async function withCodex<T>(answer: object, use: () => Promise<T>) {
  const bin = mkdtempSync(join(tmpdir(), 'orvyn-bin-'));
  writeFileSync(join(bin, 'codex'), `#!${process.execPath}
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  const reply = method === 'initialize' ? { result: {} } : method === 'account/rateLimits/read' ? ${JSON.stringify(answer)} : { error: { code: -32601, message: 'unknown method ' + method } };
  console.log(JSON.stringify({ id, ...reply }));
});`);
  chmodSync(join(bin, 'codex'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${path}`;
  try { return await use(); } finally { process.env.PATH = path; }
}

test('usage per agent says when it was reported, and missing usage stays missing', async () => {
  const t = await setup();
  const [one, two] = [await t.add('claude'), await t.add('codex')];
  const before = Date.now();
  t.session(one).o.onEvent({ type: 'usage', usage: { input: 10, cached: 4, output: 1 } });
  t.session(one).o.onEvent({ type: 'usage', usage: { input: 5, cached: 0, output: 1 } });
  const get = async <T>(path: string) => await (await fetch(`http://127.0.0.1:${t.port()}/api/${path}`, { headers: { cookie: `orvyn_${t.port()}=k` } })).json() as T;
  const [a, b] = await get<AgentUsage[]>('usage');
  assert.deepEqual([a.id, a.usage], [one, { input: 15, cached: 4, output: 2 }]);
  assert(a.at! >= before && a.at! <= Date.now());
  assert.deepEqual([b.id, b.usage, b.at], [two, null, null]);
  assert.equal((await get<Limits>('usage/limits/codex')).limits[0].used, 12);
  assert.equal((await get<Limits>('usage/limits/claude')).problem, 'No limits here.');
  assert.deepEqual(await get('usage/limits/other'), { error: 'Not found.' });
});

test('Codex limits are read from its app-server, with the reset time', async () => {
  const before = Date.now();
  const r = await withCodex({ result: { rateLimits: { primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_800_000_000 }, secondary: { usedPercent: 7, windowDurationMins: 10080, resetsAt: null } }, rateLimitsByLimitId: null } }, () => codex.limits());
  assert.deepEqual(r.limits, [{ name: '5 hours', used: 42, resetsAt: 1_800_000_000_000 }, { name: '7 days', used: 7, resetsAt: null }]);
  assert.equal(r.problem, null);
  assert(r.at >= before);
});

test('Codex without limits says so', async () => {
  const none = await withCodex({ result: { rateLimits: { primary: null, secondary: null }, rateLimitsByLimitId: null } }, () => codex.limits());
  assert.deepEqual([none.limits, none.problem], [[], 'Codex reported no limits for this account.']);
  const refused = await withCodex({ error: { code: 1, message: 'sign in first' } }, () => codex.limits());
  assert.deepEqual([refused.limits, refused.problem], [[], 'Codex gave no limits: sign in first']);
});

test('several Codex limits are told apart, and a missing number is not a zero', () => {
  const window = { usedPercent: 1, windowDurationMins: 90, resetsAt: 1 };
  assert.deepEqual(codexLimits({ rateLimits: { primary: window }, rateLimitsByLimitId: { a: { limitId: 'a', limitName: 'Main', primary: window }, b: { limitId: 'b', limitName: null, primary: { windowDurationMins: null } } } }), [
    { name: 'Main, 90 minutes', used: 1, resetsAt: 1000 }, { name: 'b, Window of unknown length', used: null, resetsAt: null },
  ]);
});

test('Claude limits keep what is missing missing', () => {
  assert.deepEqual(claudeLimits(null), []);
  assert.deepEqual(claudeLimits({ five_hour: { utilization: 0, resets_at: '2026-12-21T10:00:00Z' }, seven_day: { utilization: null, resets_at: null }, seven_day_opus: null, model_scoped: [{ display_name: 'Fable', utilization: 3, resets_at: null }] }), [
    { name: '5 hours', used: 0, resetsAt: Date.UTC(2026, 11, 21, 10) }, { name: '7 days', used: null, resetsAt: null }, { name: '7 days, Fable', used: 3, resetsAt: null },
  ]);
});
