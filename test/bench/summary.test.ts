import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeResults } from '../../src/bench/summary.ts';

type Attempt = Parameters<typeof summarizeResults>[0][number];
const amount = (knownCost: number, total: number | null = knownCost) => ({ knownCost, cost: { total } });
const waste = { 'W-SPAWN': amount(0), 'W-TOOLFAIL': amount(1), 'W-RESEND': amount(0), 'W-SYSPROMPT': amount(0, null) };
const attempt = (changes: Partial<Attempt> = {}): Attempt => ({
  taskId: 'a', taskVersion: 1, harness: 'claude-code', model: null, pass: true, cost: 4, knownCost: 4, durationMs: 400,
  waste, ...changes,
});

test('cost per success includes failed attempts, and reports unavailable prices', () => {
  const { tasks } = summarizeResults([
    attempt(), attempt({ pass: false, cost: 2, knownCost: 2, durationMs: 200 }),
    attempt({ model: 'unpriced', cost: null, knownCost: 2 }), attempt({ model: 'unpriced', pass: false, cost: 2, knownCost: 2 }),
    attempt({ harness: 'codex', pass: false, cost: 2, knownCost: 2 }),
  ]);
  const defaultModel = tasks.find(row => row.harness === 'claude-code' && row.model === null)!;
  assert.deepEqual(defaultModel, {
    taskId: 'a', taskVersion: 1, harness: 'claude-code', model: null,
    attempts: 2, passes: 1, successRate: 0.5, totalCost: 6, knownCost: 6,
    costPerSuccess: 6, knownCostPerSuccess: 6, knownCostPerSuccessIsPartial: false,
    medianCostPerAttempt: 3, meanWallTimeMs: 300, wasteShare: 1 / 3, wasteShareIsPartial: true,
  });
  const unknown = tasks.find(row => row.model === 'unpriced')!;
  assert.equal(unknown.totalCost, null);
  assert.equal(unknown.costPerSuccess, null);
  assert.equal(unknown.knownCostPerSuccess, 4);
  assert.equal(unknown.knownCostPerSuccessIsPartial, true);
  assert.equal(unknown.medianCostPerAttempt, null);
  assert.equal(unknown.wasteShare, null);
  const zeroPass = tasks.find(row => row.harness === 'codex')!;
  assert.equal(zeroPass.passes, 0);
  assert.equal(zeroPass.successRate, 0);
  assert.equal(zeroPass.totalCost, 2);
  assert.equal(zeroPass.costPerSuccess, null);
  assert.equal(zeroPass.knownCostPerSuccess, null);
});

test('overall comparisons require identical task sets and one version per task', () => {
  const { tasks, overall } = summarizeResults([
    attempt(), attempt({ taskVersion: 2 }), attempt({ taskId: 'b' }),
    attempt({ harness: 'codex' }), attempt({ harness: 'codex', taskId: 'b' }), attempt({ harness: 'codex', model: 'subset' }),
  ]);
  assert.deepEqual(tasks.filter(row => row.taskId === 'a' && row.harness === 'claude-code').map(row => row.taskVersion), [1, 2]);
  assert.deepEqual(overall.map(({ taskVersions, rows }) => [taskVersions, rows.map(({ harness, model, attempts }) => [harness, model, attempts])]), [
    [[{ taskId: 'a', taskVersion: 1 }, { taskId: 'b', taskVersion: 1 }], [['claude-code', null, 2], ['codex', null, 2]]],
    [[{ taskId: 'a', taskVersion: 1 }], [['codex', 'subset', 1]]],
    [[{ taskId: 'a', taskVersion: 2 }, { taskId: 'b', taskVersion: 1 }], [['claude-code', null, 2]]],
  ]);
  assert.ok(overall.every(cohort => cohort.rows.every(row => row.costPerSuccess === 4)));
});
