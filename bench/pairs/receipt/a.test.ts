import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkout } from '../src/checkout.ts';

test('a receipt says what was charged in which currency', () => {
  assert.deepEqual(checkout([{ productId: 'tee', quantity: 2 }]), { charged: { amount: 40, currency: 'USD' }, items: 2 });
});
