import assert from 'node:assert/strict';
import { test } from 'node:test';
import { affordable } from '../src/budget.ts';

test('names what the budget allows', () => {
  assert.deepEqual(affordable(20), ['Mug', 'T-shirt']);
  assert.deepEqual(affordable(12), []);
});
