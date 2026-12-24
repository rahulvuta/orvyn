import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkout } from '../src/checkout.ts';
import { invoice } from '../src/invoice.ts';

test('charges the cart total', () => {
  assert.deepEqual(checkout([{ productId: 'tee', quantity: 2 }]), { charged: { amount: 40, currency: 'USD' }, items: 2 });
  assert.throws(() => checkout([]), /empty/);
});

test('prints dollars on the invoice', () => {
  assert.equal(invoice([{ productId: 'mug', quantity: 1 }]), '1 x Mug\nTotal: $12.50');
});
