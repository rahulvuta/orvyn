import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkout } from '../src/checkout.ts';
import { invoice } from '../src/invoice.ts';

test('charges the cart total', async () => {
  assert.deepEqual(await checkout([{ productId: 'tee', quantity: 2 }]), { charged: 40, items: 2 });
  await assert.rejects(checkout([]), /empty/);
});

test('prints dollars on the invoice', async () => {
  assert.equal(await invoice([{ productId: 'mug', quantity: 1 }]), '1 x Mug\nTotal: $12.50');
});
