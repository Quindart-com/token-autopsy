import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shippingCost } from './shipping.mjs';

test('standard shipping becomes free at 5000 cents', () => {
  assert.equal(shippingCost(4999), 599);
  assert.equal(shippingCost(5000), 0);
});

test('expedited shipping adds 1200 cents even when standard shipping is free', () => {
  assert.equal(shippingCost(4000, true), 1799);
  assert.equal(shippingCost(7000, true), 1200);
});

test('negative subtotals are invalid', () => {
  assert.throws(() => shippingCost(-1), RangeError);
});
