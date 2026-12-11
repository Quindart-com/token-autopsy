import assert from 'node:assert/strict';
import type { CallUsage, ToolCallRef } from '../../src/core/types.ts';
import type { Autopsy, AutopsyCall, Calibration, CostLine, PriceCall, RuleId, TokenAmounts } from '../../src/waste/index.ts';

export function call(callKey: string, usage: Partial<CallUsage> = {}, overrides: Partial<AutopsyCall> = {}): AutopsyCall {
  return {
    harness: 'claude-code', model: 'example-model', sessionId: 'main', callKey,
    timestamp: '2026-12-11T00:00:00.000Z', source: { file: 'fixture.jsonl', line: 1 },
    serviceTier: null, speed: null, parentSessionId: null, isSubagent: false, compactedBefore: false, toolCalls: [],
    usage: {
      inputUncached: 0, cacheRead: 0, cacheWrite: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0, reasoning: null,
      ...usage,
    },
    ...overrides,
  };
}

export function tokens(overrides: Partial<TokenAmounts> = {}): TokenAmounts {
  return { inputUncached: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUntyped: 0, output: 0, ...overrides };
}

export function tool(id: string, overrides: Partial<ToolCallRef> = {}): ToolCallRef {
  return { id, name: 'fixture-tool', failed: null, spawnPromptHash: null, spawnedSessionId: null, ...overrides };
}

export function spawn(id: string, hash: string, session: string | null): ToolCallRef {
  return tool(id, { spawnPromptHash: hash, spawnedSessionId: session });
}

export function calibration(overrides: Partial<Calibration> = {}): Calibration {
  return {
    harness: 'claude-code', model: 'example-model', harnessVersion: null, projectPath: null,
    prefixTokens: 10_000, measuredAt: '2026-12-11T00:00:00.000Z', source: 'fixture calibration', ...overrides,
  };
}

export const price: PriceCall = () => ({
  rateId: 'fixture-rate', ratesPerMTok: { inputUncached: 4, cacheRead: 0.2, cacheWrite5m: 5, cacheWrite1h: 8, output: 20 },
});

export function line(result: Autopsy, callKey: string, ruleId: RuleId): CostLine {
  const found = result.lines.find((entry) => entry.callKey === callKey && entry.ruleId === ruleId);
  assert.ok(found, `Expected ${ruleId} on ${callKey}`);
  return found;
}
