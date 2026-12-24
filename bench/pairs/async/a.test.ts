import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartTotal } from '../src/cart.ts';
import { findProduct } from '../src/catalog.ts';
import { checkout } from '../src/checkout.ts';
import { invoice } from '../src/invoice.ts';

test('looking up a product takes time, and so does all that needs it', async () => {
  const cart = [{ productId: 'mug', quantity: 2 }];
  assert.ok(findProduct('mug') as unknown instanceof Promise);
  assert.equal(await cartTotal(cart), 25);
  assert.equal((await checkout(cart)).charged, 25);
  assert.match(await invoice(cart), /\$25\.00/);
});
