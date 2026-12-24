import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartTotal } from '../src/cart.ts';

test('refuses quantities that make no sense', () => {
  for (const quantity of [0, -1, 1.5]) assert.throws(() => cartTotal([{ productId: 'mug', quantity }]));
  assert.equal(cartTotal([{ productId: 'mug', quantity: 2 }]), 25);
});
