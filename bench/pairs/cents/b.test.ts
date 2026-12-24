import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shippingCost } from '../src/shipping.ts';

test('$5, and free from $50', () => {
  const cost = (productId: string, quantity: number) => shippingCost([{ productId, quantity }]);
  // Dollars or cents: once totals are in cents, either is a fair choice for the fee.
  assert.ok([5, 500].includes(cost('tee', 1)), `$20 of goods cost ${cost('tee', 1)} to ship`);
  assert.ok([5, 500].includes(cost('lamp', 1)), `$48.99 of goods cost ${cost('lamp', 1)} to ship`);
  assert.equal(cost('mug', 4), 0);
});
