import assert from 'node:assert/strict';
import { test } from 'node:test';
import { savings } from '../src/savings.ts';

test('says how much cheaper the second cart is', async () => {
  assert.equal(await savings([{ productId: 'tee', quantity: 2 }], [{ productId: 'mug', quantity: 2 }]), 15);
});
