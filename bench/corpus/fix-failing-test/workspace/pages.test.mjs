import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pageCount } from './pages.mjs';

test('counts a partially filled last page', () => {
  assert.equal(pageCount(21, 10), 3);
});

test('counts exact pages', () => {
  assert.equal(pageCount(20, 10), 2);
});
