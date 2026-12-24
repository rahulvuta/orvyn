import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkout } from '../src/checkout.ts';
import { invoice } from '../src/invoice.ts';

test('charges the cart total', () => {
  assert.deepEqual(checkout([{ sku: 'tee', quantity: 2 }]), { charged: 40, items: 2 });
  assert.throws(() => checkout([]), /empty/);
});

test('prints dollars on the invoice', () => {
  assert.equal(invoice([{ sku: 'mug', quantity: 1 }]), '1 x Mug\nTotal: $12.50');
});
