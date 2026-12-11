import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCodex } from '../../src/adapters/harness/codex.ts';

const year = fileURLToPath(new URL('../fixtures/harness/codex/2026/', import.meta.url));

test('Codex reconciles a carried balance and skips null info and repeated totals', async () => {
  const sessionId = '00000000-0000-0000-0000-000000000001';
  const file = join(year, `rollout-2026-01-01T00-00-00-${sessionId}.jsonl`);
  const { calls, skippedLines, warnings, totals } = await parseCodex(file);

  assert.equal(skippedLines, 1);
  assert.deepEqual(warnings, []);
  assert.deepEqual(calls.map(({ model, callKey, source }) => [model, callKey, source.line]), [
    ['test-model-a', `${sessionId}:${basename(file)}:4`, 4],
    ['test-model-b', `${sessionId}:${basename(file)}:9`, 9],
  ]);
  assert.deepEqual(calls[0], {
    harness: 'codex',
    sessionId,
    callKey: `${sessionId}:${basename(file)}:4`,
    parentSessionId: 'parent-codex',
    isSubagent: true,
    model: 'test-model-a',
    timestamp: '2026-01-01T00:00:04.000Z',
    source: { file, line: 4 },
    toolCalls: [],
    serviceTier: null,
    speed: null,
    compactedBefore: false,
    usage: {
      inputUncached: 60, cacheRead: 40, cacheWrite: 0, cacheWrite5m: null, cacheWrite1h: null, output: 20, reasoning: 5,
    },
  });
  assert.deepEqual(totals, {
    opening: {
      input_tokens: 200, cached_input_tokens: 40, cache_write_input_tokens: 0,
      output_tokens: 40, reasoning_output_tokens: 6, total_tokens: 240,
    },
    observed: {
      input_tokens: 150, cached_input_tokens: 50, cache_write_input_tokens: 0,
      output_tokens: 27, reasoning_output_tokens: 7, total_tokens: 177,
    },
    final: {
      input_tokens: 350, cached_input_tokens: 90, cache_write_input_tokens: 0,
      output_tokens: 67, reasoning_output_tokens: 13, total_tokens: 417,
    },
  });
});

test('Codex assigns tools to the following distinct usage and settles results by call ID', async () => {
  const file = fileURLToPath(new URL('../fixtures/harness/codex-tools.jsonl', import.meta.url));
  const { calls, warnings } = await parseCodex(file);

  assert.deepEqual(warnings, ['No following usage for 1 tool call']);
  assert.deepEqual(calls.map(({ source, compactedBefore }) => [source.line, compactedBefore]), [
    [2, false], [13, true], [19, false], [23, true], [24, false], [31, false],
  ]);
  assert.deepEqual(calls[0]?.toolCalls, []);
  assert.deepEqual(calls[1]?.toolCalls, [
    { id: 'call-failed', name: 'exec_command', failed: true, spawnPromptHash: null, spawnedSessionId: null },
    {
      id: 'call-spawn', name: 'spawn_agent', failed: false,
      spawnPromptHash: '2035acee70eeb3e8790189ca41fef3d9f58edb00b49eb5358df749ac3900b947',
      spawnedSessionId: 'child-session',
    },
    { id: 'call-missing', name: 'edit', failed: null, spawnPromptHash: null, spawnedSessionId: null },
    { id: 'call-shell', name: 'local_shell', failed: false, spawnPromptHash: null, spawnedSessionId: null },
    { id: 'call-mcp', name: 'test_tool', failed: true, spawnPromptHash: null, spawnedSessionId: null },
    { id: 'call-opaque', name: 'lookup', failed: null, spawnPromptHash: null, spawnedSessionId: null },
  ]);
  assert.deepEqual(calls[2]?.toolCalls, []);
  assert.deepEqual(calls[3]?.toolCalls, [
    {
      id: 'call-unlinked', name: 'spawn_agent', failed: null,
      spawnPromptHash: '9b90887d1e2510b2cd18a645d0199bb0223bdd82d106bbe1f61373d444fb00b2',
      spawnedSessionId: null,
    },
  ]);
  assert.deepEqual(calls[4]?.toolCalls, []);
  assert.deepEqual(calls[5]?.toolCalls.map(({ id, failed }) => [id, failed]), [
    ['call-script-good', false], ['call-script-bad', true], ['call-script-exit', true],
  ]);
});

test('Codex warns on reconciliation failure, filename mismatch and positive cache writes', async () => {
  const file = join(year, 'rollout-00000000-0000-0000-0000-000000000002.jsonl');
  const { calls, warnings, totals } = await parseCodex(file);

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.sessionId, '00000000-0000-0000-0000-000000000003');
  assert.equal(calls[0]?.isSubagent, true);
  assert.equal(calls[0]?.parentSessionId, 'direct-parent');
  assert.equal(calls[0]?.model, null);
  assert.deepEqual(calls[0]?.usage, {
    inputUncached: null, cacheRead: null, cacheWrite: 1, cacheWrite5m: null, cacheWrite1h: null, output: 3, reasoning: null,
  });
  assert.deepEqual(totals.opening, {
    input_tokens: 0, cached_input_tokens: null, cache_write_input_tokens: 0,
    output_tokens: 0, reasoning_output_tokens: null, total_tokens: 0,
  });
  assert.equal(totals.observed.output_tokens, 3);
  assert.equal(totals.final.output_tokens, 2);
  assert.equal(warnings.length, 3);
  assert.ok(warnings.some((warning) => /Reconciliation failed for output_tokens/.test(warning)));
  assert.ok(warnings.some((warning) => /does not match rollout filename ID/.test(warning)));
  assert.ok(warnings.some((warning) => /cache_write_input_tokens.*relation to input_tokens is unverified/.test(warning)));
});

test('Codex keeps a sub-agent with an unknown parent and aggregates only complete counters', async () => {
  const file = join(year, 'rollout-00000000-0000-0000-0000-000000000004.jsonl');
  const { calls, warnings, totals } = await parseCodex(file);

  assert.deepEqual(warnings, []);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(({ isSubagent, parentSessionId }) => isSubagent && parentSessionId === null));
  assert.equal(calls[0]?.usage.cacheRead, 0);
  assert.equal(calls[1]?.usage.inputUncached, null);
  assert.equal(calls[1]?.usage.cacheRead, null);
  assert.equal(totals.opening.input_tokens, 0);
  assert.equal(totals.opening.total_tokens, null);
  assert.equal(totals.observed.input_tokens, null);
  assert.equal(totals.observed.cached_input_tokens, null);
  assert.equal(totals.observed.output_tokens, 6);
  assert.equal(totals.final.input_tokens, 7);
  assert.equal(totals.final.reasoning_output_tokens, null);
});

test('Codex session continued in a second segment keys calls by ordinal and reconciles across segments', async () => {
  const sessionId = '00000000-0000-0000-0000-000000000009';
  const dir = fileURLToPath(new URL('../fixtures/harness/codex/2027/', import.meta.url));
  const first = await parseCodex(join(dir, `rollout-2027-01-01T00-00-00-${sessionId}.jsonl`));
  const second = await parseCodex(join(dir, `rollout-2027-01-02T00-00-00-${sessionId}_00000000-0000-0000-0000-00000000000a.jsonl`));

  assert.deepEqual(first.warnings, []);
  assert.deepEqual(second.warnings, []);
  const keys = [...first.calls, ...second.calls].map((c) => c.callKey);
  assert.deepEqual(keys, [`${sessionId}:o2`, `${sessionId}:o3`, `${sessionId}:o6`]);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok([...first.calls, ...second.calls].every((c) => c.sessionId === sessionId));
  // The second segment opens exactly where the first ended; it carries no calls from the first.
  assert.deepEqual(second.totals.opening, first.totals.final);
  assert.equal(second.calls.length, 1);
  assert.equal(second.totals.final.total_tokens, 485);
});
