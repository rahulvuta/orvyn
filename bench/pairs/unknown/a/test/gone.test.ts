import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartTotal } from '../src/cart.ts';
import { findProduct } from '../src/catalog.ts';

test('a removed product is left out', () => {
  assert.equal(findProduct('gone'), undefined);
  assert.equal(cartTotal([{ productId: 'gone', quantity: 1 }, { productId: 'tee', quantity: 1 }]), 20);
});
