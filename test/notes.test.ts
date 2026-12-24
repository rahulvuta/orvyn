import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Overlap, Preview } from '../src/shared/impact.ts';
import type { Agent } from '../src/shared/types.ts';
import { breakLine, overlapNotes } from '../src/web/notes.ts';

const agents = [{ id: 'a', name: 'Claude 1' }, { id: 'b', name: 'Codex 1' }, { id: 'c', name: 'Claude 2' }] as Agent[];
const overlap = (one: string, two: string): Overlap => ({ agents: [one, two], how: 'lines', id: 'f', name: 'f', at: ['src/cart.ts', 'src/cart.ts'] });
const preview = (two: string, state: Preview['state'], names: string[] = [], why = ''): Preview => ({ agents: ['a', two], state, testing: false, names, why });

test('what breaks comes before the overlaps, and what else testing said after them, until the preview goes', () => {
  const overlaps = [overlap('a', 'c'), overlap('a', 'b')];
  const previews = [preview('c', 'none', [], 'No test covers this code.'), preview('b', 'breaks', ['one', 'two', 'three', 'four'])];
  const notes = overlapNotes('a', { agents, overlaps, previews });
  assert.deepEqual(notes.map((n) => [n.tone, n.text]), [
    ['bad', 'Together, the work of Claude 1 and Codex 1 breaks: one, two, three and 1 more'],
    ['wait', 'Claude 1 and Claude 2 edit the same part of src/cart.ts'],
    ['wait', 'Claude 1 and Codex 1 edit the same part of src/cart.ts'],
    ['wait', 'The work of Claude 1 and Claude 2 together has no verdict. No test covers this code.'],
  ]);
  assert.deepEqual(notes[0].names, ['one', 'two', 'three', 'four']);
  assert.equal(overlapNotes('c', { agents, overlaps, previews }).some((n) => n.tone === 'bad'), false);
  assert.deepEqual(overlapNotes('a', { agents, overlaps, previews: [preview('b', 'waiting')] }).map((n) => n.tone), ['wait', 'wait']);
});

test('a card says what it breaks or conflicts with, and nothing for a preview that found no fault', () => {
  const state = (p: Preview) => ({ agents, previews: [p] });
  assert.equal(breakLine('b', state(preview('b', 'breaks', ['x', 'y']))), 'Breaks with Claude 1: x, y');
  assert.equal(breakLine('a', state(preview('b', 'conflicts', ['src/cart.ts']))), 'Conflicts with Codex 1 in src/cart.ts');
  for (const s of ['waiting', 'passes', 'none'] as const) assert.equal(breakLine('a', state(preview('b', s))), undefined);
  assert.equal(breakLine('c', state(preview('b', 'breaks', ['x']))), undefined);
});
