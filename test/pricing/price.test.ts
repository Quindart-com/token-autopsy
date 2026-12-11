import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallUsage, ModelCall } from '../../src/core/types.ts';
import { priceCall } from '../../src/pricing/price.ts';

function call(model: string | null, usage: Partial<CallUsage> = {}): ModelCall {
  return {
    harness: 'claude-code', sessionId: 'session', callKey: 'message', parentSessionId: null, isSubagent: false,
    model, timestamp: '2026-12-11T00:00:00.000Z', source: { file: 'synthetic.jsonl', line: 1 },
    toolCalls: [], compactedBefore: false, serviceTier: null, speed: null,
    usage: {
      inputUncached: 0, cacheRead: 0, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0,
      output: 0, reasoning: null, ...usage,
    },
  };
}

test('prices all Anthropic token classes once, with reasoning included in output', () => {
  const priced = priceCall(call('claude-opus-5-5', {
    inputUncached: 1_000_000, cacheRead: 1_000_000, cacheWrite: 2_000_000,
    cacheWrite5m: 1_000_000, cacheWrite1h: 1_000_000, output: 1_000_000, reasoning: 750_000,
  }));
  assert.deepEqual(priced, {
    rateId: 'claude-opus-5-5', total: 37.2,
    perClass: { inputUncached: 4, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8, cacheWriteUntyped: 0, output: 20 },
  });
});

test('uses the Haiku prompt tier at exactly 100,000 and switches at 100,001', () => {
  const usage = { inputUncached: 50_000, cacheRead: 49_998, cacheWrite: 2, cacheWrite5m: 1, cacheWrite1h: 1, output: 1 };
  assert.deepEqual(priceCall(call('claude-haiku-5-5', usage)).perClass, {
    inputUncached: 0.005, cacheRead: 0.00049998, cacheWrite5m: 0.000000125,
    cacheWrite1h: 0.0000002, cacheWriteUntyped: 0, output: 0.0000005,
  });
  assert.deepEqual(priceCall(call('claude-haiku-5-5', { ...usage, cacheRead: 49_999 })).perClass, {
    inputUncached: 0.025, cacheRead: 0.00249995, cacheWrite5m: 0.000000625,
    cacheWrite1h: 0.000001, cacheWriteUntyped: 0, output: 0.0000025,
  });
  for (const key of ['inputUncached', 'cacheRead', 'cacheWrite'] as const) {
    const priced = priceCall(call('claude-haiku-5-5', { ...usage, [key]: null }));
    assert.equal(priced.total, null);
    assert.equal(priced.reason, 'unknown-prompt-size');
  }
});

test('matches exact and suffixed model IDs while preserving unknown prices', () => {
  for (const suffix of ['', '[1m]', '-20261103', '-20261103[1m]']) {
    const priced = priceCall(call(`claude-opus-5-5${suffix}`, { output: 1_000_000 }));
    assert.equal(priced.total, 20);
    assert.equal(priced.rateId, 'claude-opus-5-5');
  }
  for (const model of ['claude-opus-5-5-beta', 'claude-opus-5-5-2026-11-03', 'gpt-6', null]) {
    const priced = priceCall(call(model, { output: 10 }));
    assert.equal(priced.total, null);
    assert.equal(priced.rateId, null);
    assert.equal(priced.reason, 'unknown-model');
    assert.equal(priced.perClass.output, null);
    assert.equal(priced.perClass.inputUncached, 0);
  }
});

test('never assumes a TTL or prices inconsistent cache write counts', () => {
  const noSplit = priceCall(call('claude-sonnet-5-5', { cacheWrite: 100, cacheWrite5m: null, cacheWrite1h: null }));
  assert.deepEqual(noSplit.perClass, {
    inputUncached: 0, cacheRead: 0, cacheWrite5m: null, cacheWrite1h: null, cacheWriteUntyped: null, output: 0,
  });
  assert.equal(noSplit.total, null);
  const partial = priceCall(call('claude-sonnet-5-5', { cacheWrite: 100, cacheWrite5m: 20, cacheWrite1h: null }));
  assert.equal(partial.perClass.cacheWrite5m, 0.00005);
  assert.equal(partial.perClass.cacheWriteUntyped, null);
  assert.equal(partial.total, null);
  const zero = priceCall(call('claude-sonnet-5-5', { cacheWrite5m: null, cacheWrite1h: null }));
  assert.equal(zero.perClass.cacheWrite5m, null);
  assert.equal(zero.perClass.cacheWrite1h, null);
  assert.equal(zero.perClass.cacheWriteUntyped, 0);
  assert.equal(zero.total, 0);
  assert.equal(priceCall(call('claude-sonnet-5-5', { cacheWrite: null, cacheWrite5m: 1 })).total, 0.0000025);
  assert.equal(priceCall(call('claude-sonnet-5-5', { cacheWrite: 1, cacheWrite5m: 2 })).total, null);
});

test('converts exact integer class costs and totals to decimal dollars only at the boundary', () => {
  const priced = priceCall(call('claude-sonnet-5-5', { cacheRead: 3, inputUncached: 1 }));
  assert.equal(priced.perClass.cacheRead, 0.0000003);
  assert.equal(priced.total, 0.0000023);
});

test('uses the standard table only for standard or unreported modes', () => {
  const standard = { ...call('claude-opus-5-5', { output: 10 }), serviceTier: 'standard', speed: 'standard' };
  assert.equal(priceCall(standard).total, 0.0002);
  const fast = priceCall({ ...standard, speed: 'fast' });
  assert.equal(fast.total, null);
  assert.equal(fast.rateId, null);
  assert.equal(fast.perClass.output, null);
  assert.equal(fast.perClass.cacheRead, 0);
  assert.equal(fast.reason, 'unsupported-speed');
  const priority = priceCall({ ...standard, serviceTier: 'priority' });
  assert.equal(priority.total, null);
  assert.equal(priority.reason, 'unsupported-service-tier');
});
