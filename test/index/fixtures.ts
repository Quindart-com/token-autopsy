import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IndexResultSet } from '../../src/index/build.ts';

type Attempt = IndexResultSet['results'][number];
const tokens = { inputUncached: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUntyped: 0, output: 0 };
const tally = (knownCost: number, total: number | null = knownCost) => ({
  tokens, knownCost, cost: { ...tokens, total }, unknownLineCount: total === null ? 1 : 0,
});

export function attempts(taskId: string, model: string, changes: Partial<Attempt>[] = [{}, {}, {}]): Attempt[] {
  return changes.map((change, index) => ({
    schemaVersion: 1, taskId, taskVersion: 1, harness: 'claude-code', harnessVersion: '2.1.0', model, repetition: index + 1,
    startedAt: `2026-12-11T00:00:0${index}.000Z`, durationMs: [300, 100, 200, 400][index]!,
    timedOut: false, exitCode: 0, pass: true, checkerError: null, criteria: [], callCount: 1, tokens,
    cost: 1, knownCost: 1, taxonomyVersion: '0.1.0', priceTableVersion: '1', toolVersion: '0.0.0',
    waste: { 'C-BASE': tally(1), 'W-SPAWN': tally(0.1), 'W-TOOLFAIL': tally(0), 'W-RESEND': tally(0), 'W-SYSPROMPT': tally(0) },
    ...change,
    sessionIds: change.sessionIds ?? [JSON.stringify([taskId, model, index, change.taskVersion ?? 1, change.startedAt ?? null])],
  }));
}

export function resultSet(results: Attempt[], tasks = [{ id: 'a', version: 1 }, { id: 'b', version: 1 }]): IndexResultSet {
  const configs = new Map(results.map(({ harness, model }) => [JSON.stringify([harness, model]), { id: harness, model }]));
  return { dir: 'synthetic', manifest: { tasks, harnesses: [...configs.values()] }, results };
}

export function exampleResults(): Attempt[] {
  const amounts = (values: number[], passes: number) => values.map((cost, i) => ({ cost, knownCost: cost, pass: i < passes }));
  return [
    ...attempts('a', 'balanced', amounts([4, 2, 2], 2)),
    ...attempts('b', 'balanced', amounts([18, 9, 9], 1)),
    ...attempts('a', 'fast', amounts([4, 4, 4], 3)),
    ...attempts('b', 'fast', amounts([1, 1, 1], 3)),
    ...attempts('a', 'limited', amounts([0.2, 0.2, 0.2], 3)),
    ...attempts('b', 'limited', amounts([0.2, 0.2, 0.2], 0)),
  ];
}

export async function writeBenchmark(dir: string, data = resultSet(exampleResults())): Promise<void> {
  await mkdir(dir, { recursive: true });
  await Promise.all([
    writeFile(join(dir, 'manifest.json'), JSON.stringify({
      schemaVersion: 1, ...data.manifest, repetitions: 3,
      taxonomyVersion: 'latest', priceTableVersion: 'latest', toolVersion: 'latest',
    })),
    writeFile(join(dir, 'results.jsonl'), data.results.map(result => `${JSON.stringify(result)}\n`).join('')),
  ]);
}
