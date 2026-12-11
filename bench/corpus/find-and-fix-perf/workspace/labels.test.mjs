import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uniqueLabels } from './labels.mjs';

test('keeps the first occurrence of each label', () => {
  assert.deepEqual(uniqueLabels(['oak', 'pine', 'oak', 'ash', 'pine']), ['oak', 'pine', 'ash']);
});

test('returns a new array without mutating the input', () => {
  const input = ['oak'];
  const result = uniqueLabels(input);
  assert.notEqual(result, input);
  assert.deepEqual(input, ['oak']);
});
