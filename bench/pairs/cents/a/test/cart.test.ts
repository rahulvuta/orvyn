import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartTotal } from '../src/cart.ts';

test('adds up the cart', () => {
  assert.equal(cartTotal([{ productId: 'mug', quantity: 2 }, { productId: 'tee', quantity: 1 }]), 4500);
  assert.equal(cartTotal([]), 0);
});
