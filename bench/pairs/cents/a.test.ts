import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartTotal } from '../src/cart.ts';
import { checkout } from '../src/checkout.ts';
import { invoice } from '../src/invoice.ts';

test('totals and charges are whole cents, invoices print dollars', () => {
  const cart = [{ productId: 'lamp', quantity: 1 }, { productId: 'mug', quantity: 1 }];
  assert.equal(cartTotal(cart), 6149);
  assert.equal(checkout(cart).charged, 6149);
  assert.match(invoice(cart), /\$61\.49/);
});
