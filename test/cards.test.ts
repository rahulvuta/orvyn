import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freePlace } from '../src/web/move.ts';
import type { Node } from '@xyflow/react';
import { merge } from '../src/web/cards.ts';

const card = (id: string, more: Partial<Node> = {}): Node => ({ id, type: 'session', position: { x: 0, y: 0 }, data: { tag: 'Done' }, ...more });

test('a card keeps its measured size and its place when the canvas updates, so it is never hidden', () => {
  const measured = { width: 300, height: 122 };
  const old = [card('a', { measured, position: { x: 50, y: 60 }, dragging: true }), card('b', { measured })];

  const [a, b, c] = merge(old, [card('a', { selected: true }), card('b', { data: { tag: 'Working' } }), card('c')]);
  assert.deepEqual([a.measured, a.position, a.dragging, a.selected], [measured, { x: 50, y: 60 }, true, true]);
  assert.deepEqual([b.measured, b.data], [measured, { tag: 'Working' }]);
  assert.equal(c.measured, undefined);

  assert.equal(merge(old, [card('a'), card('b')]), old, 'nothing changed, nothing is drawn again');
  assert.deepEqual(merge(old, [card('b')]).map((n) => n.id), ['b']);
});

test('a card that turns up later takes a free place, not one another card moved into', () => {
  const card = { width: 300, height: 122 };
  assert.deepEqual(freePlace([], 200, card), { x: 0, y: 200 });
  const row = [0, 356, 712].map((x) => ({ x, y: 0, ...card }));
  assert.deepEqual(freePlace(row, 0, card), { x: 0, y: 170 });
});
