import assert from 'node:assert/strict';
import { test } from 'node:test';
import { giftNote } from '../src/gift.ts';

test('lists what is in the gift', () => {
  assert.equal(giftNote([{ productId: 'mug', quantity: 2 }, { productId: 'tee', quantity: 1 }]), '2 x Mug, 1 x T-shirt');
});
