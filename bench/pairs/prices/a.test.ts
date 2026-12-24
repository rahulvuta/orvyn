import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartTotal } from '../src/cart.ts';
import { findProduct } from '../src/catalog.ts';
import { checkout } from '../src/checkout.ts';

test('the catalog holds cents, the shop still answers in dollars', () => {
  assert.equal(findProduct('mug').price, 1250);
  assert.equal(cartTotal([{ productId: 'lamp', quantity: 1 }]), 48.99);
  assert.equal(checkout([{ productId: 'tee', quantity: 2 }]).charged, 40);
});
