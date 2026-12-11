import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { parseCodex } from '../../src/adapters/harness/codex.ts';
import { discoverCodexLogs } from '../../src/adapters/harness/discover.ts';

test('Codex discovery covers several roots and zstd-compressed archived rollouts', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ta-codex-'));
  const live = join(home, 'sessions', '2026', '01', '01');
  const archived = join(home, 'archived_sessions');
  mkdirSync(live, { recursive: true });
  mkdirSync(archived, { recursive: true });
  const id = '00000000-0000-0000-0000-0000000000bb';
  const usage = { input_tokens: 10, cached_input_tokens: 4, cache_write_input_tokens: 0, output_tokens: 2, reasoning_output_tokens: 0, total_tokens: 12 };
  const text = [
    { type: 'session_meta', payload: { id } },
    { type: 'turn_context', payload: { model: 'test-model' } },
    { type: 'event_msg', timestamp: '2026-01-01T00:00:01.000Z', payload: { type: 'token_count', info: { last_token_usage: usage, total_token_usage: usage } } },
  ].map((row) => JSON.stringify(row)).join('\n') + '\n';
  const compressed = join(archived, `rollout-2026-01-01T00-00-00-${id}.jsonl.zst`);
  writeFileSync(compressed, zstdCompressSync(Buffer.from(text)));
  writeFileSync(join(live, 'rollout-2026-01-01T00-00-00-00000000-0000-0000-0000-0000000000cc.jsonl'), '');

  const files = await discoverCodexLogs([join(home, 'sessions'), archived]);
  assert.equal(files.length, 2);
  assert.ok(files.includes(compressed));

  const { calls, warnings } = await parseCodex(compressed);
  assert.deepEqual(warnings, []);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.sessionId, id);
  assert.equal(calls[0]?.usage.inputUncached, 6);
});
