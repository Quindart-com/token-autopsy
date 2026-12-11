import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ModelCall } from '../../src/core/types.ts';
import { openStore } from '../../src/store/store.ts';

export function temporaryDirectory(t: TestContext): string {
  const directory = mkdtempSync(join(tmpdir(), 'token-autopsy-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function memoryStore(t: TestContext) {
  const store = openStore(':memory:');
  t.after(() => store.close());
  return store;
}

export function modelCall(file: string, overrides: Partial<ModelCall> = {}): ModelCall {
  return {
    harness: 'claude-code',
    sessionId: 'session',
    callKey: 'message',
    parentSessionId: null,
    isSubagent: false,
    model: null,
    serviceTier: null,
    speed: null,
    timestamp: '2026-12-11T10:00:00.000Z',
    usage: {
      inputUncached: 0, cacheRead: null, cacheWrite: null, cacheWrite5m: null,
      cacheWrite1h: 0, output: 7, reasoning: null,
    },
    toolCalls: [],
    compactedBefore: false,
    source: { file, line: 1 },
    ...overrides,
  };
}
