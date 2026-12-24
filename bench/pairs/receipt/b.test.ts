import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkout } from '../src/checkout.ts';
import { points } from '../src/points.ts';

test('one point per whole dollar', () => {
  assert.equal(points(checkout([{ productId: 'mug', quantity: 1 }])), 12);
  assert.equal(points(checkout([{ productId: 'tee', quantity: 2 }])), 40);
});
