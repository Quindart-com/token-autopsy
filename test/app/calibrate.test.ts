import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { calibrate, type ProcessRunner } from '../../src/app/calibrate.ts';
import { claudeCall, writeRows } from '../fixtures/t3/app-fixture.ts';
import { memoryStore, temporaryDirectory } from '../store/fixtures.ts';

test('calibrates from the first call in the exact Claude session and announces the paid operation', async t => {
  const store = memoryStore(t);
  const cwd = temporaryDirectory(t);
  const claudeRoot = join(cwd, 'claude');
  const codexRoot = join(cwd, 'codex');
  let notice = false;
  let n = 0;
  const runner: ProcessRunner = async (command, args, directory) => {
    assert.equal(directory, cwd);
    assert.equal(command, 'claude');
    if (n++ === 0) {
      assert.deepEqual(args, ['--version']);
      assert.equal(notice, false);
      return { stdout: '2.1.5 (Claude Code)\n' };
    }
    assert.ok(notice);
    const session = args[3]!;
    assert.deepEqual(args, ['-p', 'ok', '--session-id', session, '--model', 'sonnet']);
    const first = claudeCall(session, 'first', cwd);
    const second = claudeCall(session, 'second', cwd, '2.1.5', '2026-12-01T00:01:00.000Z');
    second.message.usage.input_tokens = 20_000;
    writeRows(join(claudeRoot, 'fixture', 'calibration.jsonl'), [first, second]);
    return { stdout: 'ok\n' };
  };
  const measured = await calibrate({
    store, cwd, claudeRoot, codexRoot, harness: 'claude-code', model: 'sonnet', runner,
    notice: message => { notice = /charges/.test(message); },
  });
  assert.equal(n, 2);
  assert.equal(measured.prefixTokens, 12_005);
  assert.equal(measured.model, 'claude-sonnet-4-6');
  assert.equal(measured.harnessVersion, '2.1.5');
  assert.match(measured.source, /calibration\.jsonl:1$/);
  assert.deepEqual(store.listCalibrations().map(row => ({ ...row })), [measured]);
});

test('refuses calibration when the first Codex call omits a context component', async t => {
  const store = memoryStore(t);
  const cwd = temporaryDirectory(t);
  const codexRoot = join(cwd, 'codex');
  const runner: ProcessRunner = async (command, args) => {
    assert.equal(command, 'codex');
    if (args[0] === '--version') return { stdout: 'codex-cli 0.177.0' };
    assert.deepEqual(args, ['exec', '--json', '--skip-git-repo-check', '-m', 'fixture-model', 'ok']);
    writeRows(join(codexRoot, 'rollout-calibration.jsonl'), [
      { type: 'session_meta', payload: { id: 'new-session' } },
      { type: 'turn_context', payload: { model: 'fixture-model' } },
      { timestamp: '2026-12-01T00:00:00.000Z', type: 'event_msg', payload: {
        type: 'token_count', info: { last_token_usage: { input_tokens: 25, cached_input_tokens: 0, output_tokens: 1 } },
      } },
    ]);
    return { stdout: '{"type":"thread.started","thread_id":"new-session"}\n' };
  };
  await assert.rejects(calibrate({
    store, cwd, codexRoot, claudeRoot: join(cwd, 'claude'), harness: 'codex', model: 'fixture-model',
    runner, notice: () => {},
  }), /unknown context counts for cacheWrite/);
  assert.deepEqual(store.listCalibrations(), []);
});
