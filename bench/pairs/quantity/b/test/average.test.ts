import assert from 'node:assert/strict';
import { test } from 'node:test';
import { averagePrice } from '../src/average.ts';

test('averages over all items', () => {
  assert.equal(averagePrice([{ productId: 'mug', quantity: 2 }, { productId: 'tee', quantity: 1 }]), 15);
  assert.equal(averagePrice([]), 0);
});
