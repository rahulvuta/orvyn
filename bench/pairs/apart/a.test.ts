import assert from 'node:assert/strict';
import { test } from 'node:test';
import { search } from '../src/catalog.ts';

test('finds products by part of their name', () => {
  assert.deepEqual(search('LAMP').map((p) => p.id), ['lamp']);
  assert.deepEqual(search('m').map((p) => p.id), ['mug', 'lamp']);
  assert.deepEqual(search('sofa'), []);
});
