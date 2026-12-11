import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appFixture } from '../fixtures/t3/app-fixture.ts';

const cli = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

test('CLI reports costs with rule labels and formats coverage and unknowns', t => {
  const { storePath, t3Path, claudeRoot, codexRoot } = appFixture(t);
  const run = (...args: string[]) => spawnSync(process.execPath, [
    '--no-warnings', cli, '--store', storePath, '--t3-db', t3Path, '--claude-root', claudeRoot, '--codex-root', codexRoot, ...args,
  ], { encoding: 'utf8' });
  const ingest = run('ingest', '--json');
  assert.equal(ingest.status, 0, ingest.stderr);
  assert.deepEqual(JSON.parse(ingest.stdout), {
    callsAdded: 7, filesScanned: 6, filesParsed: 6, filesSkipped: 0, warnings: [], vanishedFiles: [],
  });

  const output = run('report', '--task', 'main', '--no-ingest');
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /Total cost unknown · known cost \$\d+\.\d{4}/);
  assert.match(output.stdout, /^ *C-BASE +exact +12,015 tokens +\$0\.0362/m);
  // An uncalibrated W-SYSPROMPT is stated once in the summary and Notes, not repeated under every call.
  assert.doesNotMatch(output.stdout, /^ +W-SYSPROMPT +exact +unknown tokens/m);
  assert.match(output.stdout, /W-SYSPROMPT[^\n]*no matching calibration/);
  assert.match(output.stdout, /Coverage gaps[\s\S]*unlinked-run[\s\S]*missing-log[\s\S]*unknown-model/);
  for (const line of output.stdout.split(/\r?\n/).slice(3).filter(line => line.includes('$'))) {
    assert.match(line, /^ *(C-BASE|W-[A-Z]+) /);
  }

  const json = run('report', '--task', 'main', '--no-children', '--no-ingest', '--json');
  assert.equal(json.status, 0, json.stderr);
  const report = JSON.parse(json.stdout);
  assert.deepEqual(Object.keys(report), ['task', 'runs', 'children', 'autopsy', 'coverage']);
  assert.equal(report.autopsy.totalCost, null);
  assert.equal(report.autopsy.calls.length, 4);
  assert.deepEqual(report.children, []);

  const tasks = run('tasks', '--json', '--limit', '1', '--since', '2026-12-01');
  assert.equal(tasks.status, 0, tasks.stderr);
  const { tasks: summaries } = JSON.parse(tasks.stdout);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].id, 'main');
  assert.equal(summaries[0].callCount, 7);
  assert.equal(summaries[0].totalCost, null);
  assert.deepEqual(summaries[0].harnesses, ['claude-code', 'codex']);

  const waste = run('waste', '--task', 'main', '--json');
  assert.equal(waste.status, 0, waste.stderr);
  const wasteJson = JSON.parse(waste.stdout);
  assert.equal(wasteJson.totals.shareOfTotalCost, null);
  assert.ok(wasteJson.lines.length > 0);
  assert.ok(wasteJson.lines.every((line: { ruleId: string }) => line.ruleId.startsWith('W-')));
  assert.ok(wasteJson.rules.every((rule: { knownCost: number }, i: number) =>
    i === 0 || rule.knownCost <= wasteJson.rules[i - 1].knownCost));

  assert.equal(run('--help').status, 0);
  assert.equal(run('report').status, 2);
  assert.equal(run('tasks', '--since', 'yesterday').status, 2);
  assert.equal(run('tasks', '--limit', '-1').status, 2);
  assert.equal(run('calibrate', '--harness', 'unknown', '--cwd', 'fixture').status, 2);
  const missing = run('report', '--task', 'missing', '--no-ingest');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Task missing was not found/);
  assert.equal(missing.stdout, '');
});
