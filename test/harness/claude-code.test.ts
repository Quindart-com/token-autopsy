import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseClaudeCode } from '../../src/adapters/harness/claude-code.ts';

const project = fileURLToPath(new URL('../fixtures/harness/claude/project/', import.meta.url));

test('Claude Code keeps the last usage-bearing row per session and message', async () => {
  const file = join(project, 'session-main.jsonl');
  const { calls, skippedLines, warnings } = await parseClaudeCode(file);

  assert.equal(skippedLines, 1);
  assert.deepEqual(calls.map(({ sessionId, callKey, source }) => [sessionId, callKey, source.line]), [
    ['session-main', 'msg-two', 3],
    ['session-main', 'msg-one', 5],
    ['session-main', 'msg-three', 7],
    ['session-other', 'msg-one', 9],
  ]);
  assert.deepEqual(calls[1], {
    harness: 'claude-code',
    sessionId: 'session-main',
    callKey: 'msg-one',
    isSubagent: false,
    parentSessionId: null,
    model: 'test-claude',
    timestamp: '2026-01-01T00:00:05.000Z',
    source: { file, line: 5 },
    toolCalls: [],
    serviceTier: null,
    speed: null,
    compactedBefore: false,
    usage: {
      inputUncached: 11, cacheRead: 7, cacheWrite: 9, cacheWrite5m: 4, cacheWrite1h: 5, output: 13, reasoning: 3,
    },
  });
  assert.equal(calls[2]?.usage.inputUncached, 4);
  assert.equal(calls[2]?.usage.output, 6);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0]!, /Conflicting usage for message msg-three at lines 6 and 7/);
  assert.match(warnings[1]!, /^Excluded 1 synthetic row$/);
});

test('Claude Code collects split tool blocks and resolves results after emission', async () => {
  const file = fileURLToPath(new URL('../fixtures/harness/claude-tools.jsonl', import.meta.url));
  const { calls, warnings } = await parseClaudeCode(file);

  assert.deepEqual(warnings, []);
  assert.deepEqual(calls.map(({ callKey, compactedBefore }) => [callKey, compactedBefore]), [
    ['msg-one', false], ['msg-two', true], ['msg-three', false], ['msg-four', true], ['msg-five', false],
  ]);
  assert.deepEqual(calls[0]?.toolCalls, [
    { id: 'read-failed', name: 'Read', failed: true, spawnPromptHash: null, spawnedSessionId: null },
    { id: 'read-successful', name: 'Read', failed: false, spawnPromptHash: null, spawnedSessionId: null },
    {
      id: 'spawn-linked', name: 'Agent', failed: false,
      spawnPromptHash: '2035acee70eeb3e8790189ca41fef3d9f58edb00b49eb5358df749ac3900b947',
      spawnedSessionId: 'agent-test',
    },
    { id: 'read-unknown', name: 'Read', failed: null, spawnPromptHash: null, spawnedSessionId: null },
    {
      id: 'spawn-legacy', name: 'Task', failed: false,
      spawnPromptHash: 'b017e241c66e6e36764227b9d3ee4c2602ca317178e05f556ad010b76bf5e6dc',
      spawnedSessionId: 'agent-legacy',
    },
    {
      id: 'spawn-unlinked', name: 'Agent', failed: null,
      spawnPromptHash: '9b90887d1e2510b2cd18a645d0199bb0223bdd82d106bbe1f61373d444fb00b2',
      spawnedSessionId: null,
    },
  ]);
  assert.ok(calls.slice(1).every(({ toolCalls }) => toolCalls.length === 0));
});

test('Claude Code distinguishes unknown usage from reported zeros', async () => {
  const { calls } = await parseClaudeCode(join(project, 'session-main.jsonl'));

  assert.equal(calls[0]?.model, null);
  assert.deepEqual(calls[0]?.usage, {
    inputUncached: 0, cacheRead: null, cacheWrite: null, cacheWrite5m: null, cacheWrite1h: null, output: 4, reasoning: null,
  });
  assert.equal(calls[3]?.usage.inputUncached, null);
});

test('Claude Code sub-agent calls use the agent session ID and retain their parent', async () => {
  const file = join(project, 'session-main', 'subagents', 'agent-test.jsonl');
  const { calls, warnings } = await parseClaudeCode(file);

  assert.equal(calls.length, 1);
  assert.deepEqual(warnings, []);
  assert.equal(calls[0]?.sessionId, 'agent-test');
  assert.equal(calls[0]?.isSubagent, true);
  assert.equal(calls[0]?.parentSessionId, 'session-main');
  assert.equal(calls[0]?.usage.cacheWrite, 0);
  assert.equal(calls[0]?.usage.cacheWrite5m, 0);
  assert.equal(calls[0]?.usage.cacheWrite1h, null);
  assert.deepEqual(calls[0]?.source, { file, line: 1 });
});
