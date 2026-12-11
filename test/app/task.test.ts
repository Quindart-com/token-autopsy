import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { projectPath } from '../../src/app/provenance.ts';
import { renderHtml, wasteReport } from '../../src/app/report.ts';
import { buildTaskAutopsy } from '../../src/app/task.ts';
import { AppTaskReader } from '../../src/app/task-reader.ts';
import { openStore } from '../../src/store/store.ts';
import { appFixture } from '../fixtures/t3/app-fixture.ts';

test('joins canonical calls across T3 threads, unassigned items and recursive harness children', async (t) => {
  const fixture = appFixture(t);
  const t3 = new AppTaskReader(fixture.t3Path);
  const store = openStore(fixture.storePath);
  try {
    const options = { threadId: 'main', store, t3, claudeRoot: fixture.claudeRoot, codexRoot: fixture.codexRoot };
    store.insertCalibration({
      harness: 'claude-code', harnessVersion: '2.1.5', model: 'claude-sonnet-4-6',
      projectPath: projectPath(fixture.cwd), prefixTokens: 11_000, source: 'fixture', sessionId: 'calibration',
      measuredAt: '2026-12-01T00:00:00.000Z',
    });
    const report = await buildTaskAutopsy(options);
    assert.deepEqual(report.children, ['child', 'absent-child']);
    assert.deepEqual(report.runs.map(run => [run.id, run.callCount]), [['main-run', 4], ['unlinked-run', 0], ['child-run', 2]]);
    assert.deepEqual(report.autopsy.calls.filter(call => call.runId === null).map(call => call.callKey), ['unassigned-call']);
    assert.equal(report.autopsy.calls.length, 7);
    assert.equal(report.autopsy.lines.filter(line => line.ruleId === 'C-BASE').length, 7);
    assert.equal(report.autopsy.totalCost, null);
    assert.ok(report.autopsy.totals.overall.knownCost > 0);
    assert.deepEqual(report.coverage, {
      runsWithoutSessions: [{ threadId: 'main', runId: 'unlinked-run', ordinal: 2 }],
      sessionsWithoutCalls: [{ harness: 'claude-code', sessionId: 'missing-log' }],
      unpricedCalls: [{ model: 'fixture-model', reason: 'unknown-model', callCount: 2 }],
      missingThreads: ['absent-child'],
      unlinkedUnassignedItems: [],
    });
    const rule = report.autopsy.lines.find(line => line.callKey === 'main-call' && line.ruleId === 'W-SYSPROMPT');
    assert.equal(rule?.params?.calibrationSource, 'fixture');
    assert.equal(rule?.cost.total, 0.0029865);
    const mismatched = report.autopsy.lines.find(line => line.callKey === 'second-call' && line.ruleId === 'W-SYSPROMPT');
    assert.equal(mismatched?.cost.total, null);
    assert.equal(mismatched?.params?.calibrationSource, undefined);
    const root = await buildTaskAutopsy({ ...options, includeChildren: false, ingestFirst: false });
    assert.deepEqual(root.children, []);
    assert.equal(root.autopsy.calls.length, 4);
  } finally {
    store.close();
    t3.close();
  }
});

test('attributes calls across shared run sessions without double counting and reports fully priced task totals', async t => {
  const { storePath, t3Path, claudeRoot, codexRoot } = appFixture(t);
  const writer = new DatabaseSync(t3Path);
  try {
    writer.exec(`
      DELETE FROM orchestration_v2_projection_run_attempts WHERE attempt_id = 'attempt-missing';
      UPDATE orchestration_v2_projection_run_attempts SET run_id = 'unlinked-run', attempt_ordinal = 1
        WHERE attempt_id = 'attempt-main';
      INSERT INTO orchestration_v2_projection_run_attempts
        (attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider, provider_thread_id, status, payload_json)
      VALUES ('attempt-shared', 'main', 'main-run', 1, 'node', 'claudeAgent', 'p1', 'completed', '{"nativeThreadId":"session"}');
      UPDATE orchestration_v2_projection_runs
        SET payload_json = '{"startedAt":"2026-12-01T00:00:00.000Z"}', completed_at = '2026-12-01T00:00:00.500Z'
        WHERE run_id = 'main-run';
      UPDATE orchestration_v2_projection_runs
        SET payload_json = '{"startedAt":"2026-12-01T00:00:00.501Z"}', completed_at = '2026-12-01T00:00:01.000Z'
        WHERE run_id = 'unlinked-run';
    `);
  } finally {
    writer.close();
  }
  const t3 = new AppTaskReader(t3Path);
  const store = openStore(storePath);
  try {
    const report = await buildTaskAutopsy({ threadId: 'main', store, t3, claudeRoot, codexRoot, includeChildren: false });
    assert.deepEqual(report.runs.map(run => run.callCount), [3, 1]);
    assert.equal(report.autopsy.totalCost, 0.144606);
    assert.equal(report.autopsy.totals.overall.knownCost, 0.144606);
    const waste = wasteReport(report);
    assert.equal(waste.totals.cost, null);
    assert.equal(waste.totals.shareOfTotalCost, 0.036 / 0.144606);
    assert.match(renderHtml(report), /<meter min="0" max="1" value="[^"]+" aria-label="W-RESEND share">/);
  } finally {
    store.close();
    t3.close();
  }
});
