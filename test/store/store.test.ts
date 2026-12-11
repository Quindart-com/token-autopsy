import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { priceCall } from '../../src/pricing/price.ts';
import { openStore, type SourceFile } from '../../src/store/store.ts';
import { memoryStore, modelCall, temporaryDirectory } from './fixtures.ts';

function source(file: string): SourceFile {
  return { file, harness: 'claude-code', size: 10, mtimeMs: 1.25 };
}

test('upgrades v1 to v2 in place, retains calibrations on reopen, and refuses a higher version', (t) => {
  const path = join(temporaryDirectory(t), 'nested', 'store.sqlite');
  const call = modelCall('session.jsonl');
  const store = openStore(path);
  store.replaceSource(source(call.source.file), { calls: [call], skippedLines: 0, warnings: [] });
  store.close();

  const v1 = new DatabaseSync(path);
  v1.exec("DROP TABLE calibrations; UPDATE meta SET value = '1' WHERE key = 'schema_version'");
  v1.close();
  const reopened = openStore(path);
  assert.deepEqual(reopened.readCalls(), [call]);
  assert.deepEqual(reopened.listCalibrations(), []);
  const calibration = {
    harness: 'claude-code' as const, harnessVersion: '2.1.5', model: 'claude-sonnet-4-6', projectPath: '/fixture',
    prefixTokens: 10_005, measuredAt: '2026-12-11T00:00:00.000Z', source: 'fixture:1', sessionId: 'fixture',
  };
  reopened.insertCalibration(calibration);
  reopened.close();

  const v2 = openStore(path);
  assert.deepEqual(v2.listCalibrations().map(row => ({ ...row })), [calibration]);
  v2.close();

  const db = new DatabaseSync(path);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, '2');
  db.exec("UPDATE meta SET value = '3' WHERE key = 'schema_version'");
  assert.throws(() => openStore(path), /Unsupported store schema version 3/);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM calls').get()?.count, 1);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value, '3');
  db.close();
});

test('round-trips unknown usage and tool outcomes separately from explicit zero and false', (t) => {
  const store = memoryStore(t);
  const file = 'agent.jsonl';
  const call = modelCall(file, {
    model: 'claude-sonnet-4-6', parentSessionId: 'parent', isSubagent: true, compactedBefore: true,
    serviceTier: 'standard', speed: 'fast',
    toolCalls: [
      { id: 'first', name: 'spawn', failed: null, spawnPromptHash: '0'.repeat(64), spawnedSessionId: 'child' },
      { id: 'second', name: 'read', failed: false, spawnPromptHash: null, spawnedSessionId: null },
      { id: 'third', name: 'read', failed: true, spawnPromptHash: null, spawnedSessionId: null },
    ],
  });
  store.replaceSource(source(file), { calls: [call], skippedLines: 2, warnings: ['synthetic warning'] });
  const stored = store.readCalls({ harness: 'claude-code', sessionId: 'session' });
  assert.deepEqual(stored, [call]);
  const cost = priceCall(stored[0]!);
  assert.equal(cost.perClass.inputUncached, 0);
  assert.equal(cost.perClass.cacheRead, null);
  assert.equal(cost.total, null);
  assert.deepEqual(store.readCalls({ harness: 'codex' }), []);
});

test('canonical calls and tools use the earliest source, then source path, across replacements', (t) => {
  const store = memoryStore(t);
  const originalFile = 'z-original.jsonl';
  const copyFile = 'a-copy.jsonl';
  const tieFile = 'b-tie.jsonl';
  const timestamp = '2026-12-11T10:00:00.000100Z';
  const original = modelCall(originalFile, {
    timestamp,
    toolCalls: [{ id: 'original-tool', name: 'read', failed: false, spawnPromptHash: null, spawnedSessionId: null }],
  });
  const copy = modelCall(copyFile, {
    sessionId: 'fork', timestamp,
    toolCalls: [{ id: 'copied-tool', name: 'read', failed: null, spawnPromptHash: null, spawnedSessionId: null }],
  });
  const tie = modelCall(tieFile, { sessionId: 'resumed', timestamp });
  const early = modelCall(originalFile, {
    callKey: 'earlier-message', timestamp: '2026-12-11T11:00:00.000000+01:00', source: { file: originalFile, line: 2 },
  });
  assert.equal(store.replaceSource(source(tieFile), { calls: [tie], skippedLines: 0, warnings: [] }), 1);
  assert.equal(store.replaceSource(source(copyFile), { calls: [copy], skippedLines: 0, warnings: [] }), 0);
  assert.deepEqual(store.readCalls(), [copy]);
  assert.equal(store.replaceSource(source(originalFile), { calls: [original, early], skippedLines: 0, warnings: [] }), 1);
  assert.deepEqual(store.readCalls({ sessionId: 'fork' }), []);
  assert.deepEqual(store.readCalls().find((call) => call.callKey === 'message'), original);
  assert.equal(store.replaceSource({ ...source(originalFile), mtimeMs: 2 }, {
    calls: [original, early], skippedLines: 0, warnings: [],
  }), 0);
  assert.deepEqual(store.readCalls().find((call) => call.callKey === 'message'), original);

  const reparsed = { ...original, source: { file: originalFile, line: 3 } };
  assert.equal(store.replaceSource({ ...source(originalFile), size: 20 }, {
    calls: [early, reparsed], skippedLines: 0, warnings: [],
  }), 0);
  assert.deepEqual(store.readCalls().find((call) => call.callKey === 'message'), reparsed);

  const codex = modelCall('rollout.jsonl', { harness: 'codex' });
  assert.equal(store.replaceSource({ ...source(codex.source.file), harness: 'codex' }, {
    calls: [codex], skippedLines: 0, warnings: [],
  }), 1);
  assert.deepEqual(store.readCalls({ harness: 'codex' }), [codex]);
  assert.equal(store.readCalls().length, 3);
});

test('a failed replacement rolls back source, call and tool rows', (t) => {
  const store = memoryStore(t);
  const file = 'original.jsonl';
  const call = modelCall(file, {
    toolCalls: [{ id: 'tool', name: 'read', failed: false, spawnPromptHash: null, spawnedSessionId: null }],
  });
  store.replaceSource(source(file), { calls: [call], skippedLines: 0, warnings: [] });
  const before = store.getSource(file);
  const invalid = { ...call, toolCalls: [{ ...call.toolCalls[0]!, name: null as unknown as string }] };
  assert.throws(() => store.replaceSource({ ...source(file), size: 12 }, {
    calls: [invalid], skippedLines: 0, warnings: [],
  }), /NOT NULL/);
  assert.deepEqual(store.getSource(file), before);
  assert.deepEqual(store.readCalls(), [call]);
});
