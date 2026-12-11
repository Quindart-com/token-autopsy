import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverClaudeCodeLogs, discoverCodexLogs } from '../../src/adapters/harness/discover.ts';

const fixtures = fileURLToPath(new URL('../fixtures/harness/', import.meta.url));

test('Claude Code discovery includes nested sub-agent logs', async () => {
  const root = join(fixtures, 'claude');
  assert.deepEqual(await discoverClaudeCodeLogs(root), [
    join(root, 'project', 'session-main.jsonl'),
    join(root, 'project', 'session-main', 'subagents', 'agent-test.jsonl'),
  ]);
});

test('Codex discovery includes only rollout JSONL files under the configured root', async () => {
  const root = join(fixtures, 'codex');
  assert.deepEqual(await discoverCodexLogs(root), [
    join(root, '2026', 'rollout-00000000-0000-0000-0000-000000000002.jsonl'),
    join(root, '2026', 'rollout-00000000-0000-0000-0000-000000000004.jsonl'),
    join(root, '2026', 'rollout-2026-01-01T00-00-00-00000000-0000-0000-0000-000000000001.jsonl'),
    join(root, '2027', 'rollout-2027-01-01T00-00-00-00000000-0000-0000-0000-000000000009.jsonl'),
    join(root, '2027', 'rollout-2027-01-02T00-00-00-00000000-0000-0000-0000-000000000009_00000000-0000-0000-0000-00000000000a.jsonl'),
  ]);
});

test('Discovered logs are empty when the configured root does not exist', async () => {
  const root = join(fixtures, 'absent');
  assert.deepEqual(await discoverClaudeCodeLogs(root), []);
  assert.deepEqual(await discoverCodexLogs(root), []);
});
