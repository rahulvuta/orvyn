import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartTotal } from '../src/cart.ts';
import { invoice } from '../src/invoice.ts';

test('a line names its product with sku', () => {
  assert.equal(cartTotal([{ sku: 'mug', quantity: 2 }, { sku: 'tee', quantity: 1 }]), 45);
  assert.equal(invoice([{ sku: 'mug', quantity: 1 }]), '1 x Mug\nTotal: $12.50');
});
