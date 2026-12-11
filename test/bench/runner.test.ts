import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { projectPath } from '../../src/app/provenance.ts';
import { loadCorpus } from '../../src/bench/corpus.ts';
import { createBenchHarness, runProcess, type ProcessResult, type ProcessRunner } from '../../src/bench/harness.ts';
import { runBenchmark } from '../../src/bench/runner.ts';
import { summarizeDirectory } from '../../src/bench/summary.ts';
import { openStore } from '../../src/store/store.ts';

const processResult = (fields: Partial<ProcessResult> = {}): ProcessResult => ({
  exitCode: 0, timedOut: false, durationMs: 200, stdout: '', stderr: '', ...fields,
});
const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'benchmark-test-'));
  const store = openStore(':memory:');
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });
  const task = (await loadCorpus()).find(task => task.id === 'fix-failing-test')!;
  return { root, task, store, outDir: join(root, 'output with spaces'), claudeRoot: join(root, 'claude'), codexRoot: join(root, 'codex') };
}

function modelCall(sessionId: string, cwd: string, id: string, input: number, output: number, content: object[] = []) {
  return {
    type: 'assistant', sessionId, cwd, version: '2.1.341', timestamp: new Date().toISOString(),
    message: { id, model: 'claude-sonnet-4-6', content, usage: {
      input_tokens: input, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: output,
    } },
  };
}

test('fresh workspaces, grading, session attribution, archive files, append and summary', async t => {
  const config = await fixture(t);
  const { task, store, outDir, claudeRoot } = config;
  const workspaces: string[] = [];
  let versionCalls = 0;
  const runner: ProcessRunner = async (command, args, options) => {
    if (command === process.execPath) {
      assert.equal(options.cwd, task.directory);
      assert.deepEqual(args, ['check.mjs', workspaces.at(-1)]);
      return runProcess(command, args, options);
    }
    assert.equal(command, 'claude');
    if (args[0] === '--version') {
      versionCalls++;
      return processResult({ stdout: '2.1.341 (Claude Code)\n' });
    }
    const { cwd, timeoutSeconds } = options;
    const sessionId = args[args.indexOf('--session-id') + 1]!;
    assert.match(sessionId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(args, ['-p', '--output-format', 'json', '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
      '--session-id', sessionId, '--model', 'sonnet', '--allowedTools', 'Bash(node *)', 'PowerShell(node *)', '--', task.prompt]);
    assert.equal(timeoutSeconds, task.timeoutSeconds);
    assert.notEqual(cwd, task.directory);
    assert.deepEqual((await readdir(cwd)).sort(), ['pages.mjs', 'pages.test.mjs']);
    assert.equal(await readFile(join(cwd, 'pages.mjs'), 'utf8'), await readFile(join(task.directory, 'workspace', 'pages.mjs'), 'utf8'));
    workspaces.push(cwd);
    if (workspaces.length === 1) await cp(join(task.directory, 'hidden', 'solution'), cwd, { recursive: true });

    const logs = join(claudeRoot, basename(cwd));
    const subagents = join(logs, sessionId, 'subagents');
    await mkdir(subagents, { recursive: true });
    await writeFile(join(logs, `${sessionId}.jsonl`), [
      modelCall(sessionId, cwd, `${sessionId}-main`, 100, 9, [{ type: 'tool_use', id: 'command', name: 'Bash' }]),
      { type: 'user', sessionId, message: { content: [{ type: 'tool_result', tool_use_id: 'command', is_error: true }] } },
    ].map(row => JSON.stringify(row)).join('\n'));
    await writeFile(join(subagents, `agent-${sessionId}.jsonl`), JSON.stringify(modelCall(sessionId, cwd, `${sessionId}-child`, 10, 3)));
    await writeFile(join(logs, 'unrelated.jsonl'), JSON.stringify(modelCall('unrelated', cwd, 'unrelated-call', 500, 500)));
    store.insertCalibration({ harness: 'claude-code', harnessVersion: '2.1.341', model: 'claude-sonnet-4-6',
      projectPath: projectPath(cwd), prefixTokens: 10_001, measuredAt: new Date().toISOString(), source: 'synthetic', sessionId: `calibration-${sessionId}` });
    return processResult({ stdout: JSON.stringify({ type: 'result', session_id: sessionId }), stderr: 'fixture diagnostic\n' });
  };
  const harness = createBenchHarness('claude-code', runner);
  const commandLine = ['token-autopsy', 'bench', 'run', '--harness', 'claude-code:sonnet'];
  const options = { ...config, harnesses: [{ harness, model: 'sonnet' }], tasks: [task], runner, commandLine };
  const [pass, fail] = await runBenchmark({ ...options, repetitions: 2 });
  assert.ok(pass && fail);
  assert.equal(versionCalls, 1);
  assert.deepEqual([pass.pass, fail.pass], [true, false]);
  assert.deepEqual([pass.repetition, fail.repetition], [1, 2]);
  assert.equal(new Set(workspaces).size, 2);
  for (const cwd of workspaces) await assert.rejects(access(cwd), { code: 'ENOENT' });

  assert.equal(pass.schemaVersion, 1);
  assert.equal(pass.taskId, task.id);
  assert.equal(pass.taskVersion, task.version);
  assert.equal(pass.harness, 'claude-code');
  assert.equal(pass.harnessVersion, '2.1.341');
  assert.equal(pass.model, 'sonnet');
  assert.ok(Number.isFinite(Date.parse(pass.startedAt)));
  assert.equal(pass.durationMs, 200);
  assert.equal(pass.exitCode, 0);
  assert.equal(pass.timedOut, false);
  assert.equal(pass.checkerError, null);
  assert.ok(pass.criteria.length > 0 && pass.criteria.every(item => item.pass));
  assert.equal(pass.callCount, 2);
  assert.deepEqual(pass.sessionIds, [pass.sessionIds[0], `agent-${pass.sessionIds[0]}`]);
  assert.deepEqual(pass.tokens, {
    inputUncached: 110, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUntyped: 0, output: 12,
  });
  assert.equal(pass.cost, 0.00051);
  assert.equal(pass.knownCost, pass.cost);
  assert.equal(pass.waste['W-TOOLFAIL'].cost.total, 0.000135);
  assert.equal(pass.waste['W-SYSPROMPT'].cost.total, 0.000006);

  const directories = (await readdir(outDir, { withFileTypes: true })).filter(entry => entry.isDirectory());
  assert.equal(directories.length, 2);
  for (const entry of directories) {
    const path = join(outDir, entry.name);
    assert.deepEqual((await readdir(path)).sort(), ['check.json', 'harness.stderr.txt', 'harness.stdout.txt', 'result.json', 'session-logs', 'workspace.diff']);
    const result = JSON.parse(await readFile(join(path, 'result.json'), 'utf8'));
    const checker = JSON.parse(await readFile(join(path, 'check.json'), 'utf8'));
    assert.deepEqual(result, result.pass ? pass : fail);
    assert.equal(checker.exitCode, result.pass ? 0 : 1);
    assert.deepEqual(JSON.parse(checker.stdout).criteria, result.criteria);
    assert.equal(JSON.parse(await readFile(join(path, 'harness.stdout.txt'), 'utf8')).session_id, result.sessionIds[0]);
    assert.equal(await readFile(join(path, 'harness.stderr.txt'), 'utf8'), 'fixture diagnostic\n');
    const diff = await readFile(join(path, 'workspace.diff'), 'utf8');
    if (result.pass) assert.match(diff, /^--- a\/pages.mjs\n\+\+\+ b\/pages.mjs\n@@ /);
    else assert.equal(diff, '');
    const files = (await readdir(join(path, 'session-logs'), { recursive: true })).map(file => basename(file));
    assert.deepEqual(files.filter(file => file.endsWith('.jsonl')).sort(), result.sessionIds.map((id: string) => `${id}.jsonl`).sort());
  }

  const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest, {
    schemaVersion: 1, tasks: [{ id: task.id, version: task.version }], harnesses: [{ id: 'claude-code', version: '2.1.341', model: 'sonnet' }],
    repetitions: 2, taxonomyVersion: pass.taxonomyVersion, priceTableVersion: pass.priceTableVersion, toolVersion: pass.toolVersion, commandLine,
  });
  const summary = await summarizeDirectory(outDir);
  assert.equal(summary.tasks[0]?.costPerSuccess, 0.00102);
  assert.equal(summary.tasks[0]?.meanWallTimeMs, 200);
  assert.ok(Math.abs(summary.tasks[0]!.wasteShare! - 0.000141 / 0.00051) < 1e-12);

  const [appended] = await runBenchmark({ ...options, repetitions: 1 });
  const lines = (await readFile(join(outDir, 'results.jsonl'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines, [pass, fail, appended]);
  const summarized = spawnSync(process.execPath, ['--no-warnings', cli, 'bench', 'summarize', outDir, '--json'], { encoding: 'utf8' });
  assert.equal(summarized.status, 0, summarized.stderr);
  assert.deepEqual(JSON.parse(summarized.stdout), await summarizeDirectory(outDir));
});

test('invalid checker reports cannot pass and timeouts preserve known cost', async t => {
  const config = await fixture(t);
  const { task, claudeRoot } = config;
  const good = JSON.stringify({ pass: true, criteria: [{ id: 'fixture', pass: true, detail: 'Matched.' }] });
  const badChecks = [processResult({ exitCode: 2, stdout: good }), processResult({ stdout: 'not json' }),
    processResult({ exitCode: 1, stdout: good }), processResult({ exitCode: null, timedOut: true, stdout: good })];
  let n = 0;
  const runner: ProcessRunner = async (command, args, { cwd }) => {
    if (command === process.execPath) return badChecks[n - 1] ?? processResult({ stdout: good });
    if (args[0] === '--version') return processResult({ stdout: '2.1.341 (Claude Code)' });
    const id = args[args.indexOf('--session-id') + 1]!;
    const path = join(claudeRoot, `${id}.jsonl`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(modelCall(id, cwd, id, 10, 3)));
    n++;
    if (n === 5) return processResult({ timedOut: true, exitCode: null, stdout: '{"type":"result",' });
    return processResult({ stdout: JSON.stringify({ session_id: id }) });
  };
  const runs = await runBenchmark({ ...config, tasks: [task], harnesses: [{ harness: createBenchHarness('claude-code', runner), model: null }],
    repetitions: 5, runner });
  for (const result of runs.slice(0, 4)) {
    assert.equal(result.pass, false);
    assert.ok(result.checkerError);
  }
  const timeout = runs[4]!;
  assert.equal(timeout.timedOut, true);
  assert.equal(timeout.exitCode, null);
  assert.equal(timeout.pass, true);
  assert.equal(timeout.checkerError, null);
  assert.equal(timeout.callCount, 1);
  assert.equal(timeout.cost, null);
  assert.equal(timeout.knownCost, 0.000075);
  assert.ok(Object.values(timeout.tokens).every(value => value === null));
});

test('Codex uses workspace-write and extracts distinct session IDs from JSON lines', async () => {
  const prompt = 'Keep "quotes", --flags, and\nline breaks.';
  const runner: ProcessRunner = async (command, args, options) => {
    assert.equal(command, 'codex');
    if (args[0] === '--version') return processResult({ stdout: 'codex-cli 0.177.0' });
    assert.deepEqual(args, ['--ask-for-approval', 'never', 'exec', '--sandbox', 'workspace-write', '--skip-git-repo-check',
      '--json', '-m', 'requested-model', '--', prompt]);
    assert.equal(options.cwd, 'test-workspace');
    assert.equal(options.timeoutSeconds, 10);
    return processResult({ stdout: 'noise\r\n{"type":"thread.started","thread_id":"root"}\r\n' +
      '{"type":"other","thread_id":"ignore"}\n{"type":"thread.started","thread_id":"root"}\n' +
      '{"type":"thread.started","thread_id":"child"}\n{"type":"thread.started"' });
  };
  const harness = createBenchHarness('codex', runner);
  assert.equal(await harness.version(), '0.177.0');
  assert.deepEqual((await harness.run({ cwd: 'test-workspace', model: 'requested-model', prompt, timeoutSeconds: 10 })).sessionIds, ['root', 'child']);
});

test('Codex rollouts retain usage and descendant logs when the model lacks a rate', async t => {
  const config = await fixture(t);
  const parentId = '00000000-0000-4000-8000-000000000001';
  const childId = '00000000-0000-4000-8000-000000000002';
  const runner: ProcessRunner = async (command, args, { cwd }) => {
    if (command === process.execPath) return processResult({ exitCode: 1,
      stdout: JSON.stringify({ pass: false, criteria: [{ id: 'fixture', pass: false, detail: 'Starter.' }] }) });
    if (args[0] === '--version') return processResult({ stdout: 'codex-cli 0.177.0' });
    assert.equal(command, 'codex');
    assert.ok(!args.includes('-m'));
    await mkdir(config.codexRoot);
    const usage = { input_tokens: 100, cached_input_tokens: 40, cache_write_input_tokens: 0,
      output_tokens: 20, reasoning_output_tokens: 5, total_tokens: 120 };
    for (const id of [parentId, childId]) {
      const source = id === childId ? { subagent: { thread_spawn: { parent_thread_id: parentId } } } : 'cli';
      await writeFile(join(config.codexRoot, `rollout-2026-01-01T00-00-00-${id}.jsonl`), [
        { type: 'session_meta', payload: { id, source, cwd, cli_version: '0.177.0' } },
        { type: 'turn_context', payload: { model: 'unpriced-codex-model' } },
        { type: 'event_msg', timestamp: new Date().toISOString(), payload: { type: 'token_count',
          info: { last_token_usage: usage, total_token_usage: usage } } },
      ].map(row => JSON.stringify(row)).join('\n'));
    }
    return processResult({ stdout: JSON.stringify({ type: 'thread.started', thread_id: parentId }) });
  };
  const [run] = await runBenchmark({ ...config, tasks: [config.task], harnesses: [{ harness: createBenchHarness('codex', runner), model: null }],
    repetitions: 1, runner });
  assert.ok(run);
  assert.deepEqual(run.sessionIds, [parentId, childId]);
  assert.equal(run.callCount, 2);
  assert.equal(run.tokens.inputUncached, 120);
  assert.equal(run.tokens.cacheRead, 80);
  assert.equal(run.tokens.output, 40);
  assert.equal(run.cost, null);
  assert.equal(run.knownCost, 0);
  assert.equal(run.checkerError, null);
  assert.equal(run.pass, false);
});

test('the process runner retains output when a Node child exceeds its deadline', async () => {
  const result = await runProcess(process.execPath, ['--eval', 'console.log("started"); setInterval(() => {}, 1_000);'],
    { cwd: process.cwd(), timeoutSeconds: 1 });
  assert.equal(result.timedOut, true);
  assert.match(result.stdout, /^started\r?\n$/);
  assert.notEqual(result.exitCode, 0);
});

test('bench run requires --yes before opening the store or creating archives', async t => {
  const { root, outDir } = await fixture(t);
  const storePath = join(root, 'should-not-exist.sqlite');
  const refused = spawnSync(process.execPath, ['--no-warnings', cli, 'bench', 'run', '--harness', 'claude-code:sonnet',
    '--harness', 'codex', '--out', outDir, '--store', storePath], { encoding: 'utf8' });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /runs real agents and spends money/);
  assert.match(refused.stderr, /Pass --yes/);
  await assert.rejects(access(outDir), { code: 'ENOENT' });
  await assert.rejects(access(storePath), { code: 'ENOENT' });
});
