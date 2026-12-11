import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIndex } from '../../src/index/build.ts';
import { attempts, exampleResults, resultSet } from './fixtures.ts';

test('computes the per-task metrics and ranks full coverage by geometric mean', () => {
  const snapshot = buildIndex([resultSet(exampleResults())]);
  assert.equal(snapshot.methodologyVersion, '0.1.0');
  assert.deepEqual(snapshot.taxonomyVersions, ['0.1.0']);
  assert.deepEqual(snapshot.priceTableVersions, ['1']);
  assert.deepEqual(snapshot.toolVersions, ['0.0.0']);
  assert.deepEqual(snapshot.harnessVersions, { 'claude-code': ['2.1.0'] });
  assert.deepEqual(snapshot.attemptDateRange, { from: '2026-12-11T00:00:00.000Z', to: '2026-12-11T00:00:02.000Z' });
  const [group] = snapshot.groups;
  assert.deepEqual(group!.ranked.map(entry => [entry.model, entry.rank, entry.indexCost]), [['fast', 1, 2], ['balanced', 2, 12]]);
  const balanced = group!.ranked[1]!;
  assert.equal(balanced.successRate, 0.5);
  assert.equal(balanced.coverage, 1);
  assert.equal(balanced.wasteShare, 0.6 / 44);
  assert.deepEqual(balanced.tasks.map(task => [task.passes, task.attempts, task.successRate, task.costPerSuccess, task.wasteShare, task.medianWallTimeMs]), [
    [2, 3, 2 / 3, 4, 0.3 / 8, 200],
    [1, 3, 1 / 3, 36, 0.3 / 36, 200],
  ]);
  const limited = group!.partialCoverage[0]!;
  assert.equal(limited.coverage, 0.5);
  assert.equal(limited.successRate, 0.5);
  assert.equal(limited.indexCost, 0.2);
  assert.equal(limited.rank, null);
  assert.equal(limited.tasks[1]?.costPerSuccess, null);
});

test('rejects missing tasks, fewer than three attempts, and checker errors', () => {
  const [group] = buildIndex([resultSet([
    ...attempts('a', 'missing'),
    ...attempts('a', 'few'), ...attempts('b', 'few', [{}, {}]),
    ...attempts('a', 'checker', [{}, {}, { checkerError: 'invalid output', pass: false }]), ...attempts('b', 'checker'),
  ])]).groups;
  assert.equal(group!.ranked.length, 0);
  assert.equal(group!.partialCoverage.length, 0);
  const [checker, few, missing] = group!.unranked;
  assert.deepEqual(group!.unranked.map(entry => entry.status), ['ineligible', 'ineligible', 'ineligible']);
  assert.equal(checker!.tasks[0]?.checkerErrors, 1);
  assert.equal(checker!.tasks[0]?.successRate, null);
  assert.equal(few!.tasks[1]?.attempts, 2);
  assert.equal(missing!.tasks[1]?.attempts, 0);
  assert.equal(missing!.coverage, null);
});

test('compares exact corpus task and version sets, including historical versions', () => {
  const aV2 = { id: 'a', version: 2 };
  const b = { id: 'b', version: 1 };
  const snapshot = buildIndex([
    resultSet([...attempts('a', 'older'), ...attempts('b', 'older')]),
    resultSet([
      ...attempts('a', 'updated'), ...attempts('a', 'updated', Array.from({ length: 3 }, () => ({ taskVersion: 2 }))),
      ...attempts('b', 'updated'),
    ], [aV2, b]),
    resultSet(attempts('b', 'subset'), [b]),
  ]);
  assert.deepEqual(snapshot.groups.map(group => [
    group.taskVersions.map(({ taskId, taskVersion }) => [taskId, taskVersion]),
    group.ranked.map(entry => entry.model),
  ]), [
    [[['a', 1], ['b', 1]], ['older', 'updated']],
    [[['a', 2], ['b', 1]], ['updated']],
    [[['b', 1]], ['subset']],
  ]);
});

test('reports the known-cost lower bound for incomplete entries and keeps them unranked', () => {
  const [group] = buildIndex([resultSet([
    ...attempts('a', 'incomplete', [{ cost: null, knownCost: 0.03 }, { knownCost: 0.1, cost: 0.1 }, { knownCost: 0.2, cost: 0.2 }]),
    ...attempts('b', 'incomplete'),
  ])]).groups;
  const [entry] = group!.unranked;
  assert.equal(entry!.status, 'incomplete');
  assert.equal(entry!.knownCostLowerBound, 3.33);
  assert.equal(entry!.tasks[0]?.knownCostLowerBound, 0.33);
  assert.equal(entry!.tasks[0]?.costPerSuccess, null);
  assert.equal(entry!.wasteShare, null);
  assert.equal(entry!.indexCost, null);
  assert.equal(entry!.rank, null);
  assert.equal(entry!.coverage, 1);
  assert.equal(entry!.successRate, 1);
});

test('pools distinct attempts and deduplicates run IDs, sessions, and sessionless records', () => {
  const results = attempts('a', 'pooled', [{ runId: 'r1' }, {}, { sessionIds: [] }]);
  const tasks = [{ id: 'a', version: 1 }];
  const first = resultSet(results.slice(0, 2), tasks);
  const second = resultSet([results[2]!, ...results, { ...results[0]!, sessionIds: ['alternate'] }], tasks);
  const [group] = buildIndex([first, second]).groups;
  assert.equal(group!.ranked[0]?.tasks[0]?.attempts, 3);
  const [duplicated] = buildIndex([first, first]).groups;
  assert.equal(duplicated!.unranked[0]?.tasks[0]?.attempts, 2);
  assert.throws(() => buildIndex([first, resultSet([{ ...results[0]!, pass: false }], tasks)]), /Conflicting duplicate/);
});

test('suppresses rankings for each mixed accounting version but allows differing tool and harness versions', () => {
  const tasks = [{ id: 'a', version: 1 }];
  const base = attempts('a', 'base');
  for (const [key, override] of [['priceTableVersion', '2'], ['taxonomyVersion', '0.2.0']]) {
    const [group] = buildIndex([resultSet([...base, ...attempts('a', 'second', [{ [key!]: override }, {}, {}])], tasks)]).groups;
    assert.equal(group!.status, 'mixed-versions');
    assert.equal(group!.ranked.length, 0);
    assert.equal(group!.unranked.length, 2);
    assert.ok(group!.unranked.every(entry => entry.rank === null));
  }
  const [group] = buildIndex([resultSet([
    ...base, ...attempts('a', 'second', [{ toolVersion: '0.0.1', harnessVersion: null }, {}, {}]),
  ], tasks)]).groups;
  assert.equal(group!.status, 'comparable');
  assert.deepEqual(group!.toolVersions, ['0.0.0', '0.0.1']);
  assert.deepEqual(group!.harnessVersions, { 'claude-code': ['2.1.0', null] });
  assert.equal(group!.ranked.length, 2);
});

test('rounds the geometric mean to eight decimal places and handles zero prices and zero successes', () => {
  const rows = (model: string, a: number, b: number, pass = true) => [
    ...attempts('a', model, Array.from({ length: 3 }, () => ({ cost: a, knownCost: a, pass }))),
    ...attempts('b', model, Array.from({ length: 3 }, () => ({ cost: b, knownCost: b, pass }))),
  ];
  const [group] = buildIndex([resultSet([...rows('rounded', 1, 2), ...rows('free', 0, 2), ...rows('failed', 1, 2, false)])]).groups;
  assert.deepEqual(group!.ranked.map(entry => entry.indexCost), [0, 1.41421356]);
  assert.equal(group!.ranked[0]?.tasks[0]?.wasteShare, null);
  assert.equal(group!.partialCoverage[0]?.indexCost, null);
});
