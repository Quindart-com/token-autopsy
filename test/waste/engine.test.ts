import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CallUsage } from '../../src/core/types.ts';
import { autopsy, type PriceCall } from '../../src/waste/index.ts';
import { calibration, call, line, price, spawn, tokens, tool } from './fixtures.ts';

test('C-BASE assigns all unclaimed classes and prices reasoning only within output', () => {
  const result = autopsy([call('1', {
    inputUncached: 11, cacheRead: 7, cacheWrite: 9, cacheWrite5m: 4, cacheWrite1h: 5, output: 13, reasoning: 3,
  })], [calibration()], {}, price);

  assert.equal(result.taxonomyVersion, '0.1.0');
  assert.deepEqual(result.lines, [{
    ruleId: 'C-BASE', bound: 'exact', callKey: '1', sessionId: 'main',
    tokens: tokens({ inputUncached: 11, cacheRead: 7, cacheWrite5m: 4, cacheWrite1h: 5, output: 13 }),
    cost: { inputUncached: 0.000044, cacheRead: 0.0000014, cacheWrite5m: 0.00002,
      cacheWrite1h: 0.00004, cacheWriteUntyped: 0, output: 0.00026, total: 0.0003654 },
  }]);
  assert.deepEqual(result.totals.overall, result.totals.byRule['C-BASE']);
  assert.deepEqual(result.totals.byRule['W-RESEND'], {
    tokens: tokens(), cost: { ...tokens(), total: 0 }, knownCost: 0, unknownLineCount: 0,
  });
});

test('W-RESEND uses only the previous context and takes uncached input before writes', () => {
  const earlier = call('a', { inputUncached: 60, output: 250 });
  const later = call('b', { inputUncached: 10, cacheRead: 20, cacheWrite: 50, cacheWrite5m: 15, cacheWrite1h: 30 });
  const result = autopsy([later, earlier], [calibration()], {}, price);
  const resent = line(result, 'b', 'W-RESEND');
  assert.equal(resent.bound, 'lower-bound');
  assert.deepEqual(resent.tokens, tokens({ inputUncached: 10, cacheWrite5m: 15, cacheWrite1h: 15 }));
  assert.deepEqual(line(result, 'b', 'C-BASE').tokens, tokens({ cacheRead: 20, cacheWrite1h: 15, cacheWriteUntyped: 5 }));
});

test('W-RESEND accepts equal contexts and an aggregate write count with no TTL information', () => {
  const result = autopsy([
    call('a', { inputUncached: 12 }),
    call('b', { inputUncached: 3, cacheRead: 2, cacheWrite: 7, cacheWrite5m: null, cacheWrite1h: null }),
  ], [calibration()], {}, price);
  assert.deepEqual(line(result, 'b', 'W-RESEND').tokens, tokens({ inputUncached: 3, cacheWriteUntyped: 7 }));
  assert.deepEqual(line(result, 'b', 'C-BASE').tokens, tokens({ cacheRead: 2, cacheWrite5m: null, cacheWrite1h: null }));
});

test('W-RESEND skips separate sessions, compaction, and shrinking context, and records why', () => {
  const result = autopsy([
    call('a', { inputUncached: 15 }),
    call('b', { inputUncached: 35 }, { sessionId: 'other' }),
    call('c', { inputUncached: 20 }, { compactedBefore: true }),
    call('d', { inputUncached: 15 }),
    call('e', { inputUncached: 30 }, { harness: 'codex' }),
  ], [calibration(), calibration({ harness: 'codex' })], {}, price);
  assert.equal(result.lines.some((entry) => entry.ruleId === 'W-RESEND'), false);
  assert.match(result.notes.join('\n'), /main\/a: no previous call/);
  assert.match(result.notes.join('\n'), /other\/b: no previous call/);
  assert.match(result.notes.join('\n'), /main\/c: context was compacted/);
  assert.match(result.notes.join('\n'), /main\/d: context size decreased/);
  assert.match(result.notes.join('\n'), /codex:main\/e: no previous call/);
});

test('W-RESEND skips any unknown context operand on either call', () => {
  const missing: Partial<CallUsage>[] = [
    { inputUncached: null }, { cacheRead: null }, { cacheWrite: null, cacheWrite1h: null },
  ];
  for (const usage of missing) {
    for (const missingCall of ['a', 'b']) {
      const result = autopsy([
        call('a', { inputUncached: 30, ...(missingCall === 'a' ? usage : {}) }),
        call('b', { inputUncached: 40, ...(missingCall === 'b' ? usage : {}) }),
      ], [calibration()], {}, price);
      assert.equal(result.lines.some((entry) => entry.ruleId === 'W-RESEND'), false);
      assert.match(result.notes.join('\n'), /main\/b: context size is unknown/);
    }
  }
});

test('W-RESEND uses complete TTL splits and claims nothing when cache reads cover the previous context', () => {
  const result = autopsy([
    call('a', { inputUncached: 1, cacheWrite: null, cacheWrite5m: 2, cacheWrite1h: 3 }),
    call('b', { cacheRead: 6, cacheWrite: null, cacheWrite5m: 1, cacheWrite1h: 2 }),
    call('c', { cacheRead: 9 }),
    call('d', { inputUncached: 9 }),
  ], [calibration()], {}, price);
  assert.deepEqual(result.lines.filter((entry) => entry.ruleId === 'W-RESEND').map((entry) => entry.callKey), ['d']);
  assert.equal(line(result, 'd', 'W-RESEND').tokens.inputUncached, 9);
  assert.equal(result.notes.some((note) => note.includes('context size is unknown')), false);
});

test('W-TOOLFAIL floors the share of output and includes all issued calls in the denominator', () => {
  const result = autopsy([call('a', { output: 19 }, { toolCalls: [
    tool('failed-a', { failed: true }), tool('success', { failed: false }), tool('missing'), tool('failed-b', { failed: true }),
  ] })], [calibration()], {}, price);
  assert.deepEqual(line(result, 'a', 'W-TOOLFAIL'), {
    ruleId: 'W-TOOLFAIL', bound: 'lower-bound', sessionId: 'main', callKey: 'a',
    tokens: tokens({ output: 9 }), cost: { ...tokens({ output: 0.00018 }), total: 0.00018 },
    params: { failedToolIds: ['failed-a', 'failed-b'] },
  });
  assert.equal(line(result, 'a', 'C-BASE').tokens.output, 10);
});

test('W-TOOLFAIL reports unknown output without allocating it', () => {
  const result = autopsy([call('a', { output: null }, { toolCalls: [tool('failed', { failed: true })] })],
    [calibration()], {}, price);
  assert.deepEqual(line(result, 'a', 'W-TOOLFAIL').tokens, tokens());
  assert.equal(line(result, 'a', 'W-TOOLFAIL').cost.total, null);
  assert.deepEqual(line(result, 'a', 'W-TOOLFAIL').params, { failedToolIds: ['failed'] });
  assert.equal(line(result, 'a', 'C-BASE').tokens.output, null);
  assert.match(result.notes.join('\n'), /W-TOOLFAIL.*output token count is unknown/);
});

test('W-SYSPROMPT uses the default threshold, takes input classes in order and caps at context size', () => {
  const result = autopsy([
    call('a', { inputUncached: 3, cacheRead: 2, cacheWrite: 8, cacheWrite5m: 3, cacheWrite1h: 4 }),
    call('b', { inputUncached: 2, cacheRead: 3 }, { sessionId: 'small' }),
  ], [calibration({ prefixTokens: 10_011 })], {}, price);
  const fixed = line(result, 'a', 'W-SYSPROMPT');
  assert.equal(fixed.bound, 'exact');
  assert.deepEqual(fixed.params, { threshold: 10_000, calibrationSource: 'fixture calibration' });
  assert.deepEqual(fixed.tokens, tokens({ inputUncached: 1, cacheRead: 2, cacheWrite5m: 3, cacheWrite1h: 4, cacheWriteUntyped: 1 }));
  assert.deepEqual(line(result, 'a', 'C-BASE').tokens, tokens({ inputUncached: 2 }));
  assert.deepEqual(line(result, 'b', 'W-SYSPROMPT').tokens, tokens({ inputUncached: 2, cacheRead: 3 }));
});

test('W-SYSPROMPT matches harness, model, path and known version, with null as a version wildcard', () => {
  const result = autopsy([
    call('exact', { inputUncached: 5 }, { sessionId: 'a', projectPath: '/one', harnessVersion: '2' }),
    call('wildcard', { inputUncached: 6 }, { sessionId: 'b', projectPath: '/two', harnessVersion: 'different' }),
    call('wrong-version', { inputUncached: 7 }, { sessionId: 'c', projectPath: '/one', harnessVersion: '1' }),
    call('unknown-version', { inputUncached: 8 }, { sessionId: 'd', projectPath: '/one' }),
    call('unknown-path', { inputUncached: 9 }, { sessionId: 'e', harnessVersion: '2' }),
    call('wrong-model', { inputUncached: 10 }, { sessionId: 'f', projectPath: '/one', harnessVersion: '2', model: 'other' }),
    call('wrong-harness', { inputUncached: 11 }, { sessionId: 'g', projectPath: '/one', harnessVersion: '2', harness: 'codex' }),
  ], [
    calibration({ prefixTokens: 103, projectPath: '/one', harnessVersion: '2', source: 'exact calibration' }),
    calibration({ prefixTokens: 104, projectPath: '/two', source: 'version wildcard' }),
  ], { sysPromptThreshold: 100 }, price);
  assert.deepEqual(line(result, 'exact', 'W-SYSPROMPT').params, { threshold: 100, calibrationSource: 'exact calibration' });
  assert.equal(line(result, 'exact', 'W-SYSPROMPT').tokens.inputUncached, 3);
  assert.deepEqual(line(result, 'wildcard', 'W-SYSPROMPT').params, { threshold: 100, calibrationSource: 'version wildcard' });
  assert.equal(line(result, 'wildcard', 'W-SYSPROMPT').tokens.inputUncached, 4);
  for (const [index, callKey] of ['wrong-version', 'unknown-version', 'unknown-path', 'wrong-model', 'wrong-harness'].entries()) {
    const fixed = line(result, callKey, 'W-SYSPROMPT');
    assert.deepEqual(fixed.params, { threshold: 100 });
    assert.deepEqual(fixed.tokens, tokens());
    assert.equal(fixed.cost.total, null);
    assert.equal(line(result, callKey, 'C-BASE').tokens.inputUncached, 7 + index);
  }
  assert.equal(result.totals.byRule['W-SYSPROMPT'].unknownLineCount, 5);
  assert.equal(result.notes.filter((note) => note.includes('no matching calibration')).length, 5);
});

test('W-SYSPROMPT keeps unknown context and conflicting calibrations visible', () => {
  const withUnknownContext = autopsy([call('a', { cacheRead: null })], [calibration({ prefixTokens: 10_001 })], {}, price);
  assert.equal(line(withUnknownContext, 'a', 'W-SYSPROMPT').cost.total, null);
  assert.deepEqual(line(withUnknownContext, 'a', 'W-SYSPROMPT').params, { threshold: 10_000, calibrationSource: 'fixture calibration' });
  assert.equal(withUnknownContext.totals.overall.tokens.cacheRead, null);
  assert.match(withUnknownContext.notes.join('\n'), /W-SYSPROMPT.*context size is unknown/);

  const withConflict = autopsy([call('a', { inputUncached: 6 })], [
    calibration({ prefixTokens: 10_003 }), calibration({ prefixTokens: 10_005, source: 'another calibration' }),
  ], {}, price);
  assert.equal(line(withConflict, 'a', 'W-SYSPROMPT').cost.total, null);
  assert.equal(line(withConflict, 'a', 'C-BASE').tokens.inputUncached, 6);
  assert.match(withConflict.notes.join('\n'), /matching calibrations disagree/);
});

test('W-SPAWN assigns every known class of a linked duplicate ahead of all other rules', () => {
  const original = call('a', {}, { sessionId: 'z-parent', toolCalls: [spawn('first', 'same-hash', 'original')] });
  const retry = call('b', {}, { sessionId: 'a-parent', toolCalls: [
    spawn('repeat', 'same-hash', 'redundant'), spawn('unlinked', 'same-hash', null), spawn('outside', 'same-hash', 'absent'),
  ] });
  const result = autopsy([
    call('child-1', { inputUncached: 9, cacheRead: 4, cacheWrite: 3, cacheWrite5m: 1, cacheWrite1h: 2, output: 8 },
      { sessionId: 'redundant', isSubagent: true, toolCalls: [tool('failed', { failed: true })] }),
    call('child-2', { inputUncached: 20, output: null }, { sessionId: 'redundant', isSubagent: true, timestamp: '2026-12-11T00:00:01Z' }),
    retry, original,
    call('first-child', { output: 2 }, { sessionId: 'original', isSubagent: true }),
  ], [calibration({ prefixTokens: 10_010 })], {}, price);
  const redundant = result.lines.filter((entry) => entry.sessionId === 'redundant');
  assert.deepEqual(redundant.map(({ callKey, ruleId }) => [callKey, ruleId]), [
    ['child-1', 'W-SPAWN'], ['child-1', 'C-BASE'], ['child-2', 'W-SPAWN'], ['child-2', 'C-BASE'],
  ]);
  assert.deepEqual(line(result, 'child-1', 'W-SPAWN').tokens, tokens({
    inputUncached: 9, cacheRead: 4, cacheWrite5m: 1, cacheWrite1h: 2, output: 8,
  }));
  assert.equal(line(result, 'child-1', 'W-SPAWN').bound, 'lower-bound');
  assert.deepEqual(line(result, 'child-1', 'W-SPAWN').params, { duplicateOfSessionId: 'original' });
  assert.deepEqual(line(result, 'child-2', 'W-SPAWN').tokens, tokens({ inputUncached: 20 }));
  assert.deepEqual(line(result, 'child-2', 'C-BASE').tokens, tokens({ output: null }));
  assert.equal(line(result, 'first-child', 'C-BASE').tokens.output, 2);
  assert.match(result.notes.join('\n'), /tool unlinked: redundant spawn has no linked session/);
  assert.match(result.notes.join('\n'), /tool outside: linked session absent has no calls/);
});

test('W-SPAWN uses chronological instants, then call keys and tool order, even if the original is unlinked', () => {
  const calls = [
    call('a', {}, { timestamp: '2026-12-11T00:00:00.00021Z', toolCalls: [spawn('repeat', 'hash', 'child')] }),
    call('z', {}, { timestamp: '2026-12-10T19:00:00.0002-05:00', toolCalls: [spawn('first', 'hash', null)] }),
    call('b', {}, { toolCalls: [spawn('first-in-call', 'other-hash', 'kept'), spawn('second-in-call', 'other-hash', 'other-child')] }),
    call('child-call', { output: 1 }, { sessionId: 'child' }),
    call('other-child-call', { output: 2 }, { sessionId: 'other-child' }),
  ];
  const result = autopsy(calls, [calibration()], {}, price);
  assert.deepEqual(result, autopsy([...calls].reverse(), [calibration()], {}, price));
  assert.equal(line(result, 'child-call', 'W-SPAWN').params, undefined);
  assert.deepEqual(line(result, 'other-child-call', 'W-SPAWN').params, { duplicateOfSessionId: 'kept' });
  assert.deepEqual(result.lines.filter((entry) => entry.sessionId === 'main').map((entry) => entry.callKey), ['b', 'z', 'a']);
});

test('W-TOOLFAIL, W-RESEND and W-SYSPROMPT allocate sequentially before C-BASE', () => {
  const result = autopsy([
    call('a', { inputUncached: 25 }),
    call('b', { inputUncached: 4, cacheRead: 7, cacheWrite: 21, cacheWrite5m: 9, cacheWrite1h: 12, output: 12 },
      { toolCalls: [tool('failed', { failed: true }), tool('ok'), tool('another')] }),
  ], [calibration({ prefixTokens: 22 })], { sysPromptThreshold: 10 }, price);
  assert.deepEqual(result.lines.filter((entry) => entry.callKey === 'b').map(({ ruleId, tokens: allocated }) => [ruleId, allocated]), [
    ['W-TOOLFAIL', tokens({ output: 4 })],
    ['W-RESEND', tokens({ inputUncached: 4, cacheWrite5m: 9, cacheWrite1h: 5 })],
    ['W-SYSPROMPT', tokens({ cacheRead: 7, cacheWrite1h: 5 })],
    ['C-BASE', tokens({ cacheWrite1h: 2, output: 8 })],
  ]);
});

test('unknowns propagate per class and in total while partial line costs remain in knownCost', () => {
  const result = autopsy([
    call('a', { inputUncached: null, cacheWrite: 5, cacheWrite5m: 2, cacheWrite1h: null, output: 5 }),
    call('b', { output: 4 }, { sessionId: 'another' }),
  ], [calibration()], {}, (entry) => entry.callKey === 'a' ? price(entry) : { ratesPerMTok: null, rateId: null });
  assert.deepEqual(result.totals.overall.tokens, tokens({
    inputUncached: null, cacheWrite5m: 2, cacheWrite1h: null, cacheWriteUntyped: 3, output: 9,
  }));
  assert.deepEqual(result.totals.overall.cost, {
    inputUncached: null, cacheRead: 0, cacheWrite5m: 0.00001, cacheWrite1h: null, cacheWriteUntyped: null,
    output: null, total: null,
  });
  assert.equal(result.totals.overall.knownCost, 0.00011);
  assert.equal(result.totals.overall.unknownLineCount, 2);
  assert.deepEqual(result.totals.byRule['C-BASE'], result.totals.overall);
});

test('inconsistent write counters preserve the reported TTLs and leave aggregate-dependent rules unknown', () => {
  const result = autopsy([
    call('a', { inputUncached: 5 }),
    call('b', { inputUncached: 5, cacheWrite: 2, cacheWrite5m: 3, cacheWrite1h: 1 }),
  ], [calibration({ prefixTokens: 10_002 })], {}, price);
  assert.deepEqual(line(result, 'b', 'C-BASE').tokens, tokens({ inputUncached: 5, cacheWrite5m: 3, cacheWrite1h: 1, cacheWriteUntyped: null }));
  assert.equal(line(result, 'b', 'W-SYSPROMPT').cost.total, null);
  assert.match(result.notes.join('\n'), /reported cache write total is smaller/);
});

test('pricing uses one lookup per original call and sums exact decimal costs across lines', () => {
  const pricedCalls: string[] = [];
  const exactPrice: PriceCall = (entry) => {
    pricedCalls.push(entry.callKey);
    assert.ok(entry.usage.output === 5_000 || entry.usage.output === 10_000);
    return price(entry);
  };
  const result = autopsy([
    call('a', { output: 5_000 }, { toolCalls: [tool('failed', { failed: true }), tool('ok', { failed: false })] }),
    call('b', { output: 10_000 }),
  ], [calibration()], {}, exactPrice);
  assert.deepEqual(pricedCalls, ['a', 'b']);
  assert.equal(line(result, 'a', 'W-TOOLFAIL').cost.output, 0.05);
  assert.equal(line(result, 'a', 'C-BASE').cost.total, 0.05);
  assert.equal(result.totals.byRule['C-BASE'].cost.total, 0.25);
  assert.equal(result.totals.overall.cost.output, 0.30);
  assert.equal(result.totals.overall.cost.total, 0.30);
  assert.equal(result.totals.overall.knownCost, 0.30);
});

test('pricing keeps sub-cent costs and handles missing individual rates', () => {
  const result = autopsy([call('a', { inputUncached: 80_000, cacheRead: 1 })], [calibration()], {}, () => ({
    rateId: 'fractional', ratesPerMTok: { inputUncached: 1.25e-7, cacheRead: null, cacheWrite5m: null, cacheWrite1h: null, output: null },
  }));
  assert.deepEqual(line(result, 'a', 'C-BASE').cost, { ...tokens({ inputUncached: 1e-8, cacheRead: null }), total: null });
  assert.equal(result.totals.overall.knownCost, 1e-8);
});

test('task total stays known when only the split between rules is unknown', () => {
  const usage = { inputUncached: 10, cacheRead: 1000, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 50, reasoning: null };
  const call = (callKey: string, timestamp: string) => ({
    harness: 'claude-code' as const, sessionId: 's', callKey, parentSessionId: null, isSubagent: false, model: 'm',
    timestamp, usage, serviceTier: null, speed: null, toolCalls: [], compactedBefore: false, source: { file: 'f', line: 1 },
  });
  const result = autopsy([call('a', '2026-01-01T00:00:00Z'), call('b', '2026-01-01T00:00:01Z')], [], {}, () => ({
    ratesPerMTok: { inputUncached: 4, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8, output: 20 }, rateId: 'r',
  }));
  assert.equal(result.totals.byRule['W-SYSPROMPT'].cost.total, null);
  assert.equal(result.totals.overall.cost.total, 0.00248);
});
