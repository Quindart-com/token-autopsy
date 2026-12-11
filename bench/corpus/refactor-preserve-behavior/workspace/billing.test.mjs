import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatInvoice, formatRefund } from './billing.mjs';

test('formats invoice and refund messages', () => {
  assert.equal(formatInvoice('Nora', 1230), 'Invoice for Nora: $12.30');
  assert.equal(formatRefund('Nora', 5), 'Refund for Nora: $0.05');
});

test('preserves the amount error message', () => {
  for (const format of [formatInvoice, formatRefund]) {
    assert.throws(() => format('Nora', -1), {
      name: 'RangeError',
      message: 'Expected nonnegative integer cents',
    });
  }
});
