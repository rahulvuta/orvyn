import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartTotal } from '../src/cart.ts';

test('adds up the cart', async () => {
  assert.equal(await cartTotal([{ productId: 'mug', quantity: 2 }, { productId: 'tee', quantity: 1 }]), 45);
  assert.equal(await cartTotal([]), 0);
});
