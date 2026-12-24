import assert from 'node:assert/strict';
import { test } from 'node:test';
import { giftNote } from '../src/gift.ts';

test('lists what is in the gift', () => {
  assert.equal(giftNote([{ sku: 'mug', quantity: 2 }, { sku: 'tee', quantity: 1 }]), '2 x Mug, 1 x T-shirt');
});
