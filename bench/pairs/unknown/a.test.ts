import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartTotal } from '../src/cart.ts';
import { findProduct } from '../src/catalog.ts';
import { invoice } from '../src/invoice.ts';

test('a product the shop no longer has is left out', () => {
  const cart = [{ productId: 'gone', quantity: 3 }, { productId: 'tee', quantity: 1 }];
  assert.equal(findProduct('gone'), undefined);
  assert.equal(cartTotal(cart), 20);
  assert.equal(invoice(cart), '1 x T-shirt\nTotal: $20.00');
});
