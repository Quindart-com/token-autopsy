import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDuration } from './duration.mjs';

test('converts duration parts to seconds', () => {
  assert.equal(parseDuration('1h30m'), 5400);
  assert.equal(parseDuration('2h5s'), 7205);
  assert.equal(parseDuration('0s'), 0);
});
