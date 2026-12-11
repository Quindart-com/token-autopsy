import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autopsy, type CostLine, type TokenAmounts } from '../../src/waste/index.ts';
import { calibration, call, price, spawn, tokens, tool } from './fixtures.ts';

test('conserves every reported class across 800 seeded random calls', () => {
  let seed = 0x51fae390;
  function random(limit: number): number {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % limit;
  }

  const samples = Array.from({ length: 800 }, (_, index) => {
    const inputUncached = random(7) === 0 ? null : random(200);
    const cacheRead = random(7) === 0 ? null : random(100);
    const output = random(7) === 0 ? null : random(100);
    const short = random(70);
    const long = random(70);
    const untyped = random(70);
    const shortAndLong = short + long;
    const writeShapes = [
      [shortAndLong, short, long, 0],
      [null, short, long, 0],
      [short + untyped, short, null, untyped],
      [untyped, null, null, untyped],
      [null, null, long, null],
      [shortAndLong + untyped, short, long, untyped],
      [0, null, null, 0],
    ] as const;
    const [cacheWrite, cacheWrite5m, cacheWrite1h, cacheWriteUntyped] = writeShapes[random(writeShapes.length)]!;
    const sessionId = `session-${random(10)}`;
    const toolCalls = Array.from({ length: random(4) }, (_, id) =>
      tool(`tool-${id}`, { failed: ([true, false, null] as const)[random(3)]! }),
    );
    const generated = call(`call-${index}`, { inputUncached, cacheRead, cacheWrite, cacheWrite5m, cacheWrite1h, output }, {
      sessionId, toolCalls, compactedBefore: random(9) === 0,
      timestamp: new Date(Date.UTC(2026, 11, 12, 0, 0, index)).toISOString(),
    });
    Object.freeze(generated.usage);
    Object.freeze(generated.toolCalls);
    Object.freeze(generated);
    // A TTL part the provider did not report is 0 when the aggregate is known; the remainder is untyped.
    const part = (value: number | null) => value ?? (cacheWrite !== null ? 0 : null);
    const expected = tokens({
      inputUncached, cacheRead, cacheWrite5m: part(cacheWrite5m), cacheWrite1h: part(cacheWrite1h), cacheWriteUntyped, output,
    });
    return { generated, expected };
  });
  const parents = [
    call('spawn-a', {}, { toolCalls: [spawn('first', 'repeated', 'session-0')] }),
    call('spawn-b', {}, { toolCalls: [spawn('second', 'repeated', 'session-1')] }),
  ];
  const result = autopsy(Object.freeze([...parents, ...samples.map(({ generated }) => generated)].reverse()),
    [calibration({ prefixTokens: 10_060 })], {}, price);
  assert.equal(new Set(result.lines.map(({ ruleId }) => ruleId)).size, 5);

  const byCall = new Map<string, CostLine[]>();
  for (const entry of result.lines) {
    const lines = byCall.get(entry.callKey) ?? [];
    lines.push(entry);
    byCall.set(entry.callKey, lines);
  }
  const keys = Object.keys(tokens()) as (keyof TokenAmounts)[];
  const expectedTotals = tokens();
  for (const { generated, expected } of samples) {
    const lines = byCall.get(generated.callKey);
    assert.ok(lines);
    const base = lines.find(({ ruleId }) => ruleId === 'C-BASE');
    assert.ok(base);
    for (const key of keys) {
      const count = expected[key];
      const label = `${generated.callKey} ${key}`;
      const allocations: (number | null)[] = lines.map((entry) => entry.tokens[key]);
      if (count === null) {
        assert.equal(base.tokens[key], null, label);
        assert.deepEqual(allocations.filter((value) => value !== 0), [null], label);
      } else {
        assert.ok(allocations.every((value) => value !== null && Number.isSafeInteger(value) && value >= 0), label);
        assert.equal(allocations.reduce<number>((sum, value) => sum + (value ?? 0), 0), count, label);
      }
      const total = expectedTotals[key];
      expectedTotals[key] = total === null || count === null ? null : total + count;
    }
  }
  assert.deepEqual(result.totals.overall.tokens, expectedTotals);
});
