import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shippingCost } from '../src/shipping.ts';

test('shipping is free from $50', () => {
  assert.equal(shippingCost([{ productId: 'tee', quantity: 1 }]), 500);
  assert.equal(shippingCost([{ productId: 'mug', quantity: 4 }]), 0);
});
