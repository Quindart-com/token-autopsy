import assert from 'node:assert/strict';
import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HarnessId } from '../../src/core/types.ts';
import { ingest } from '../../src/store/ingest.ts';
import { memoryStore, modelCall, temporaryDirectory } from './fixtures.ts';

test('ingest skips unchanged files, atomically replaces changed files and keeps vanished files', async (t) => {
  const root = temporaryDirectory(t);
  const claudeRoot = join(root, 'claude');
  const codexRoot = join(root, 'codex');
  const claude = join(claudeRoot, 'project', 'session.jsonl');
  const codex = join(codexRoot, 'rollout-test.jsonl');
  await mkdir(join(claudeRoot, 'project'), { recursive: true });
  await mkdir(codexRoot);
  await writeFile(claude, 'old');
  await writeFile(codex, 'old');
  await writeFile(join(codexRoot, 'ignored.jsonl'), 'ignored');

  const store = memoryStore(t);
  const oldClaude = modelCall(claude, { parentSessionId: 'parent', isSubagent: true,
    toolCalls: [{ id: 'old-tool', name: 'read', failed: false, spawnPromptHash: null, spawnedSessionId: null }] });
  const oldCodex = modelCall(codex, { harness: 'codex' });
  const newClaude = modelCall(claude, { callKey: 'replacement', sessionId: 'new-session', compactedBefore: true });

  const parse = t.mock.fn(async (harness: HarnessId, file: string) => {
    const text = await readFile(file, 'utf8');
    if (harness === 'codex') return { calls: [oldCodex], skippedLines: 0, warnings: [] };
    return text === 'old'
      ? { calls: [oldClaude], skippedLines: 1, warnings: ['synthetic warning'] }
      : { calls: [newClaude], skippedLines: 0, warnings: [] };
  });
  const options = { store, claudeRoot, codexRoot };

  assert.deepEqual(await ingest(options, parse), {
    filesScanned: 2, filesParsed: 2, filesSkipped: 0, callsAdded: 2,
    warnings: [`${claude}: synthetic warning`], vanishedFiles: [],
  });
  assert.deepEqual(store.readCalls({ harness: 'claude-code' }), [oldClaude]);
  assert.deepEqual(await ingest(options, parse), {
    filesScanned: 2, filesParsed: 0, filesSkipped: 2, callsAdded: 0, warnings: [], vanishedFiles: [],
  });
  assert.equal(parse.mock.callCount(), 2);

  await writeFile(claude, 'new');
  const changedTime = new Date('2026-12-10T12:00:00.000Z');
  await utimes(claude, changedTime, changedTime);
  await rm(codex);
  assert.deepEqual(await ingest(options, parse), {
    filesScanned: 1, filesParsed: 1, filesSkipped: 0, callsAdded: 1, warnings: [], vanishedFiles: [codex],
  });
  assert.equal(parse.mock.callCount(), 3);
  assert.deepEqual(store.readCalls({ harness: 'claude-code' }), [newClaude]);
  assert.deepEqual(store.readCalls({ harness: 'codex' }), [oldCodex]);
  assert.equal(await readFile(claude, 'utf8'), 'new');

  assert.deepEqual((await ingest({ ...options, codexRoot: join(root, 'other-codex') }, parse)).vanishedFiles, []);
});

test('ingest leaves the previous file rows in place when a log changes during parsing', async (t) => {
  const claudeRoot = temporaryDirectory(t);
  const file = join(claudeRoot, 'session.jsonl');
  const store = memoryStore(t);
  const options = { store, claudeRoot, codexRoot: join(claudeRoot, 'no-codex') };
  const original = modelCall(file);
  const next = modelCall(file, { callKey: 'next' });
  await writeFile(file, 'original');
  await ingest(options, async () => ({ calls: [original], skippedLines: 0, warnings: [] }));

  await writeFile(file, 'updated');
  const changing = await ingest(options, async () => {
    await writeFile(file, 'updated again');
    return { calls: [next], skippedLines: 0, warnings: [] };
  });
  assert.equal(changing.filesParsed, 0);
  assert.equal(changing.filesSkipped, 1);
  assert.match(changing.warnings[0]!, /changed during parsing/);
  assert.deepEqual(store.readCalls(), [original]);
  assert.equal((await ingest(options, async () => ({ calls: [next], skippedLines: 0, warnings: [] }))).callsAdded, 1);
  assert.deepEqual(store.readCalls(), [next]);
});
