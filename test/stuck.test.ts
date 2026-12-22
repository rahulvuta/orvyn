import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Loop } from '../src/server/stuck.ts';

type Step = [summary: string, state: 'ok' | 'failed', output?: string];
/** The number of the step at which it was found stuck, and what it repeated. */
const run = (steps: Step[]) => { const loop = new Loop(); for (const [i, [s, state, out]] of steps.entries()) { const found = loop.add(s, state === 'failed', out); if (found) return [i + 1, found.what, found.times]; } return null; };
const times = (n: number, ...steps: Step[]) => Array.from({ length: n }, () => steps).flat();
const fail: Step = ['$ npm test', 'failed', '3 failing'];

test('the same failure is stuck at the fourth time, whatever its times and temp files say', () => {
  assert.equal(run(times(3, fail)), null, 'a retry or two is normal');
  assert.deepEqual(run(times(9, fail)), [4, 'npm test', 4]);
  const noisy = (i: number): Step => ['$ npm test', 'failed', `\x1b[31m1 failing\x1b[0m (${i}.2s)\nat 2026-12-22T10:0${i}:01.5Z in /tmp/run-${i}/x.js\n# duration_ms ${i}.55`];
  assert.deepEqual(run([1, 2, 3, 4].map(noisy)), [4, 'npm test', 4]);
});

test('work that moves on is never stuck', () => {
  assert.equal(run(times(30, fail, ['Edit src/a.ts', 'ok'])), null, 'test, edit, test');
  assert.equal(run(Array.from({ length: 30 }, (_, i): Step => ['$ npm test', 'failed', `${30 - i} failing`])), null, 'fewer failures each time');
  assert.equal(run(Array.from({ length: 30 }, (_, i): Step => [`Read src/${i}.ts`, 'ok', 'x'])), null, 'another file each time');
  assert.equal(run(Array.from({ length: 30 }, (_, i): Step => ['Read src/a.ts', 'ok', `${i * 100} lines from here`])), null, 'another part of one file');
  assert.equal(run(Array.from({ length: 30 }, (_, i): Step[] => [fail, [`$ grep ${i}`, 'ok']]).flat()), null, 'looking into it');
});

test('an edit that did not work is no progress', () => {
  assert.deepEqual(run(times(9, ['Edit a.ts', 'failed', 'not found'])), [4, 'Edit a.ts', 4]);
});

test('rereading and going in circles count, waiting gets more patience', () => {
  assert.deepEqual(run(times(9, ['Read a.ts', 'ok', 'text'])), [6, 'Read a.ts', 6]);
  assert.deepEqual(run(times(9, ["$ /bin/zsh -lc 'cat a.ts'", 'ok', 'text']))?.[0], 6);
  assert.deepEqual(run(times(9, fail, ['Read a.ts', 'ok', 'text'])), [7, 'npm test', 4], 'one after the other, again and again');
  assert.deepEqual(run(times(30, ['$ git status', 'ok', 'clean'])), [20, 'git status', 20]);
  assert.equal(run(times(19, ['$ sleep 5', 'ok'], ['$ curl localhost:3000', 'failed', 'refused'])), null, 'a server that starts slowly');
  assert.equal(run(times(19, ['orvyn: query_graph', 'failed', 'No such symbol'])), null, 'perhaps another question each time');
});
