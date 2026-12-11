import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseClaudeCode } from '../../src/adapters/harness/claude-code.ts';
import { parseCodex } from '../../src/adapters/harness/codex.ts';

const dir = mkdtempSync(join(tmpdir(), 'ta-tier-'));

test('Claude Code records the logged service tier and speed per call', async () => {
  const file = join(dir, 'session-tier.jsonl');
  const usage = { input_tokens: 1, output_tokens: 2, service_tier: 'standard', speed: 'fast' };
  writeFileSync(file, JSON.stringify({
    type: 'assistant', sessionId: 'session-tier', timestamp: '2026-01-01T00:00:00.000Z',
    message: { id: 'msg-tier', model: 'test-model', usage, content: [] },
  }) + '\n');
  const { calls } = await parseClaudeCode(file);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.serviceTier, 'standard');
  assert.equal(calls[0]?.speed, 'fast');
});

test('Codex applies the service tier from thread settings to later calls only', async () => {
  const id = '00000000-0000-0000-0000-0000000000aa';
  const file = join(dir, `rollout-2026-01-01T00-00-00-${id}.jsonl`);
  const u = (input: number, total: number) => ({
    input_tokens: input, cached_input_tokens: 0, cache_write_input_tokens: 0,
    output_tokens: 1, reasoning_output_tokens: 0, total_tokens: total,
  });
  const rows = [
    { type: 'session_meta', payload: { id } },
    { type: 'turn_context', payload: { model: 'test-model' } },
    { type: 'event_msg', timestamp: '2026-01-01T00:00:01.000Z', payload: { type: 'token_count', info: { last_token_usage: u(10, 11), total_token_usage: u(10, 11) } } },
    { type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { service_tier: 'priority' } } },
    { type: 'event_msg', timestamp: '2026-01-01T00:00:02.000Z', payload: { type: 'token_count', info: { last_token_usage: u(10, 11), total_token_usage: u(20, 22) } } },
  ];
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const { calls } = await parseCodex(file);
  assert.deepEqual(calls.map((c) => [c.serviceTier, c.speed]), [[null, null], ['priority', null]]);
});
