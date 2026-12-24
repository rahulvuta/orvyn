import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wishlist } from '../src/wishlist.ts';

test('names the products', () => {
  assert.deepEqual(wishlist(['mug', 'tee']), ['Mug', 'T-shirt']);
  assert.throws(() => wishlist(['nope']), /nope/);
});
