import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Assumption, Overlap, Preview } from '../src/shared/impact.ts';
import type { Agent, Change } from '../src/shared/types.ts';
import { breakLine, firstChange, lineTag, overlapNotes } from '../src/web/notes.ts';

const agents = [{ id: 'a', name: 'Claude 1' }, { id: 'b', name: 'Codex 1' }, { id: 'c', name: 'Claude 2' }] as Agent[];
const overlap = (one: string, two: string): Overlap => ({ agents: [one, two], how: 'lines', id: 'f', name: 'f', at: ['src/cart.ts', 'src/cart.ts'] });
const preview = (two: string, state: Preview['state'], names: string[] = [], why = ''): Preview => ({ agents: ['a', two], state, testing: false, names, why });

test('what breaks comes before the overlaps, and what else testing said after them, until the preview goes', () => {
  const overlaps = [overlap('a', 'c'), overlap('a', 'b')];
  const previews = [preview('c', 'none', [], 'No test covers this code.'), preview('b', 'breaks', ['one', 'two', 'three', 'four'])];
  const notes = overlapNotes('a', { agents, overlaps, previews, assumptions: [] });
  assert.deepEqual(notes.map((n) => [n.tone, n.text]), [
    ['bad', 'Together, the work of Claude 1 and Codex 1 fails these tests: one, two, three and 1 more'],
    ['wait', 'Claude 1 and Claude 2 edit the same part of src/cart.ts'],
    ['wait', 'Claude 1 and Codex 1 edit the same part of src/cart.ts'],
    ['wait', 'The work of Claude 1 and Claude 2 together has no verdict. No test covers this code.'],
  ]);
  assert.deepEqual(notes[0].names, ['one', 'two', 'three', 'four']);
  assert.equal(overlapNotes('c', { agents, overlaps, previews, assumptions: [] }).some((n) => n.tone === 'bad'), false);
  assert.deepEqual(overlapNotes('a', { agents, overlaps, previews: [preview('b', 'waiting')], assumptions: [] }).map((n) => n.tone), ['wait', 'wait']);
});

test('a card says what it breaks or conflicts with, and nothing for a preview that found no fault', () => {
  const state = (p: Preview) => ({ agents, previews: [p], assumptions: [] });
  assert.equal(breakLine('b', state(preview('b', 'breaks', ['x', 'y']))), 'Tests fail with Claude 1: x, y');
  assert.equal(breakLine('a', state(preview('b', 'conflicts', ['src/cart.ts']))), 'Conflicts with Codex 1 in src/cart.ts');
  for (const s of ['waiting', 'passes', 'none'] as const) assert.equal(breakLine('a', state(preview('b', s))), undefined);
  assert.equal(breakLine('c', state(preview('b', 'breaks', ['x']))), undefined);
});

const assumption = (state: Assumption['state'], more: Partial<Assumption> = {}): Assumption => ({ by: 'b', of: 'a', id: 'src/cart.ts#cartTotal', name: 'cartTotal', state, testing: false, names: state === 'broken' ? ['returns dollars'] : [], why: state === 'discarded' || state === 'none' ? 'It already fails.' : '', path: 'test/dollars.test.ts', test: "test('returns dollars', () => {});", ...more });
const BROKE = 'Codex 1 expects something of cartTotal that Claude 1 changes: returns dollars';

test('a broken assumption is as serious as a break, with its test, until it holds or is gone', () => {
  const overlaps = [overlap('a', 'b')], previews = [preview('b', 'passes')];
  const notes = (assumptions: Assumption[], id = 'a') => overlapNotes(id, { agents, overlaps, previews, assumptions });
  const found = notes([assumption('broken')]);
  assert.deepEqual(found[0], { tone: 'bad', text: BROKE, names: ['returns dollars'], test: { path: 'test/dollars.test.ts', text: "test('returns dollars', () => {});" } });
  assert.deepEqual(notes([assumption('broken')], 'b'), found, 'both see it');
  assert.equal(notes([assumption('broken')], 'c').length, 0);
  // Every other verdict is a quiet line at the end, without the test.
  const quiet = (state: Assumption['state'], more?: Partial<Assumption>) => notes([assumption(state, more)]).slice(2);
  assert.deepEqual(quiet('holds'), [{ tone: 'wait', text: 'What Codex 1 expects of cartTotal still holds with the work of Claude 1' }]);
  assert.deepEqual(quiet('discarded'), [{ tone: 'wait', text: 'What Codex 1 expects of cartTotal cannot be tested. It already fails.' }]);
  assert.deepEqual(quiet('none'), [{ tone: 'wait', text: 'What Codex 1 expects of cartTotal has no verdict. It already fails.' }]);
  assert.deepEqual(quiet('waiting'), []);
  assert.deepEqual(quiet('waiting', { testing: true }), [{ tone: 'wait', text: 'Testing what Codex 1 expects of cartTotal with the work of Claude 1' }]);
  // Withdrawn or replaced, it is not in the state any more.
  assert.equal(notes([]).some((n) => n.tone === 'bad'), false);
});

test('the line and the cards of a pair say that an assumption breaks, unless the preview breaks itself', () => {
  const state = { agents, previews: [preview('b', 'passes')], assumptions: [assumption('broken'), assumption('broken', { id: 'x', names: ['returns dollars', 'whole numbers'] })] };
  assert.deepEqual(lineTag('a:b', state), { head: 'Breaks an assumption', names: ['returns dollars', 'whole numbers'], testing: false });
  assert.equal(lineTag('a:c', state), undefined);
  for (const id of ['a', 'b']) assert.equal(breakLine(id, state), 'Breaks an assumption: returns dollars');
  assert.equal(breakLine('c', state), undefined);
  const both = { ...state, previews: [preview('b', 'breaks', ['ships free'])] };
  assert.deepEqual(lineTag('a:b', both), { head: 'Together, this test fails', names: ['ships free'], testing: false });
  assert.equal(breakLine('a', both), 'Test fails with Codex 1: ships free');
  for (const s of ['waiting', 'holds', 'discarded', 'none'] as const) {
    assert.equal(lineTag('a:b', { ...state, assumptions: [assumption(s)] }), undefined);
    assert.equal(breakLine('a', { ...state, assumptions: [assumption(s)] }), undefined);
  }
});

test('the queue opens on the first change that waits for the user, else on the newest', () => {
  const change = (id: number, state: Change['state'], review?: Change['review']) => ({ id, state, review }) as Change;
  const opened = (...changes: Change[]) => firstChange(changes)?.id;
  assert.equal(opened(change(1, 'landed'), change(2, 'awaiting'), change(3, 'submitted')), 2);
  assert.equal(opened(change(1, 'submitted', 'stuck'), change(2, 'blocked')), 1);
  assert.equal(opened(change(1, 'landed'), change(2, 'submitted', 'pending'), change(3, 'canceled')), 2);
  assert.equal(opened(change(1, 'canceled')), undefined);
  assert.equal(opened(), undefined);
});
