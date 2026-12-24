import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invoice } from '../src/invoice.ts';

test('an invoice ends with thanks', () => {
  assert.equal(invoice([{ productId: 'mug', quantity: 1 }]), '1 x Mug\nTotal: $12.50\nThank you!');
});
