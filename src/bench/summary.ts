import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { asRecord } from '../adapters/harness/discover.ts';
import { label, money } from '../app/report.ts';
import type { RunResult } from './runner.ts';

const wasteRules = ['W-SPAWN', 'W-TOOLFAIL', 'W-RESEND', 'W-SYSPROMPT'] as const;
type SummaryRun = Pick<RunResult, 'taskId' | 'taskVersion' | 'harness' | 'model' | 'pass' | 'cost' | 'knownCost' | 'durationMs'> & {
  waste: Record<(typeof wasteRules)[number], { knownCost: number; cost: { total: number | null } }>;
};

interface Metrics {
  attempts: number;
  passes: number;
  successRate: number;
  totalCost: number | null;
  knownCost: number;
  costPerSuccess: number | null;
  knownCostPerSuccess: number | null;
  knownCostPerSuccessIsPartial: boolean;
  medianCostPerAttempt: number | null;
  meanWallTimeMs: number;
  wasteShare: number | null;
  wasteShareIsPartial: boolean;
}

type SummaryRow = Pick<SummaryRun, 'harness' | 'model'> & Metrics;
type TaskVersion = Pick<SummaryRun, 'taskId' | 'taskVersion'>;

interface Summary {
  tasks: (TaskVersion & SummaryRow)[];
  overall: { taskVersions: TaskVersion[]; rows: SummaryRow[] }[];
}

function summarize(runs: readonly SummaryRun[]): Metrics {
  let passes = 0;
  let knownCost = 0;
  let knownWasteCost = 0;
  let wallTimeMs = 0;
  let wasteShareIsPartial = false;
  const costs: number[] = [];
  for (const run of runs) {
    if (run.pass) passes++;
    knownCost += run.knownCost;
    wallTimeMs += run.durationMs;
    if (run.cost !== null) costs.push(run.cost);
    for (const rule of wasteRules) {
      const waste = run.waste[rule];
      knownWasteCost += waste.knownCost;
      if (waste.cost.total === null) wasteShareIsPartial = true;
    }
  }
  const attempts = runs.length;
  const incomplete = costs.length !== attempts;
  const totalCost = incomplete ? null : costs.reduce((sum, cost) => sum + cost, 0);
  costs.sort((a, b) => a - b);
  return {
    attempts, passes, successRate: passes / attempts, totalCost, knownCost,
    costPerSuccess: passes === 0 || totalCost === null ? null : totalCost / passes,
    knownCostPerSuccess: passes === 0 ? null : knownCost / passes,
    knownCostPerSuccessIsPartial: incomplete,
    medianCostPerAttempt: incomplete ? null : (costs[Math.floor((attempts - 1) / 2)]! + costs[Math.floor(attempts / 2)]!) / 2,
    meanWallTimeMs: wallTimeMs / attempts,
    wasteShare: totalCost === null || totalCost === 0 ? null : knownWasteCost / totalCost,
    wasteShareIsPartial,
  };
}

export function summarizeResults(results: readonly SummaryRun[]): Summary {
  const configs = new Map<string, SummaryRun[]>();
  for (const result of results) {
    const key = JSON.stringify([result.harness, result.model]);
    const runs = configs.get(key) ?? [];
    runs.push(result);
    configs.set(key, runs);
  }

  const tasks: Summary['tasks'] = [];
  const overall = new Map<string, Summary['overall'][number]>();
  for (const [, runs] of [...configs].sort(([a], [b]) => a.localeCompare(b))) {
    const { harness, model } = runs[0]!;
    const byTask = new Map<string, Map<number, SummaryRun[]>>();
    for (const run of runs) {
      const versions = byTask.get(run.taskId) ?? new Map<number, SummaryRun[]>();
      const attempts = versions.get(run.taskVersion) ?? [];
      attempts.push(run);
      versions.set(run.taskVersion, attempts);
      byTask.set(run.taskId, versions);
    }
    const taskIds = [...byTask.keys()].sort();
    for (const taskId of taskIds) {
      for (const [taskVersion, attempts] of byTask.get(taskId)!) {
        tasks.push({ taskId, taskVersion, harness, model, ...summarize(attempts) });
      }
    }

    // Each overall row selects one version of each task. Configurations are shown together
    // only when the entire selection matches, including which tasks were attempted.
    const chosen: TaskVersion[] = [];
    const attempts: SummaryRun[] = [];
    function addCohorts(index: number): void {
      const taskId = taskIds[index];
      if (taskId === undefined) {
        const key = JSON.stringify(chosen);
        const entry = overall.get(key) ?? { taskVersions: [...chosen], rows: [] };
        entry.rows.push({ harness, model, ...summarize(attempts) });
        overall.set(key, entry);
        return;
      }
      for (const [taskVersion, taskRuns] of byTask.get(taskId)!) {
        const length = attempts.length;
        chosen.push({ taskId, taskVersion });
        for (const run of taskRuns) attempts.push(run);
        addCohorts(index + 1);
        chosen.pop();
        attempts.length = length;
      }
    }
    addCohorts(0);
  }
  tasks.sort((a, b) => a.taskId.localeCompare(b.taskId) || a.taskVersion - b.taskVersion);
  return { tasks, overall: [...overall].sort(([a], [b]) => a.localeCompare(b)).map(([, entry]) => entry) };
}

function nonnegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isSummaryRun(value: unknown): value is SummaryRun {
  const run = asRecord(value);
  if (run?.schemaVersion !== 1 || typeof run.taskId !== 'string' || !run.taskId ||
    typeof run.taskVersion !== 'number' || !Number.isSafeInteger(run.taskVersion) || run.taskVersion < 1 ||
    run.harness !== 'claude-code' && run.harness !== 'codex' || run.model !== null && typeof run.model !== 'string' ||
    typeof run.pass !== 'boolean' || run.cost !== null && !nonnegative(run.cost) ||
    !nonnegative(run.knownCost) || !nonnegative(run.durationMs)) return false;
  const waste = asRecord(run.waste);
  return wasteRules.every(rule => {
    const total = asRecord(waste?.[rule]);
    const cost = asRecord(total?.cost);
    return nonnegative(total?.knownCost) && (cost?.total === null || nonnegative(cost?.total));
  });
}

export async function summarizeDirectory(directory: string): Promise<Summary> {
  const data = await readFile(join(directory, 'results.jsonl'), 'utf8');
  const results: SummaryRun[] = [];
  for (const [index, line] of data.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      const result: unknown = JSON.parse(line);
      if (!isSummaryRun(result)) throw new Error('Invalid benchmark result.');
      results.push(result);
    } catch (error) {
      throw new Error(`Invalid benchmark result on results.jsonl line ${index + 1}.`, { cause: error });
    }
  }
  return summarizeResults(results);
}

export function renderSummary(summary: Summary): string {
  const taskName = ({ taskId, taskVersion }: TaskVersion) => `${label(taskId)} v${taskVersion}`;
  const percent = (share: number | null) => share === null ? 'unknown' : `${(share * 100).toFixed(1)}%`;
  const renderRow = (row: SummaryRow) => {
    const partialCost = row.knownCostPerSuccessIsPartial && row.knownCostPerSuccess !== null ? ' (partial)' : '';
    const partialWaste = row.wasteShareIsPartial && row.wasteShare !== null ? ' (partial)' : '';
    return `${row.harness} / ${label(row.model ?? 'default')} · ${row.passes}/${row.attempts} passed (${percent(row.successRate)})` +
      ` · total ${money(row.totalCost)} · cost/success ${money(row.costPerSuccess)}` +
      ` · known cost/success ${money(row.knownCostPerSuccess)}${partialCost} · median attempt ${money(row.medianCostPerAttempt)}` +
      ` · mean ${(row.meanWallTimeMs / 1_000).toFixed(2)} s · waste ${percent(row.wasteShare)}${partialWaste}`;
  };
  return summary.tasks.length === 0 ? 'No benchmark attempts found.' : [
    'By task', ...summary.tasks.map(row => `${taskName(row)} · ${renderRow(row)}`),
    ...summary.overall.flatMap(({ taskVersions, rows }) => ['', `Overall · ${taskVersions.map(taskName).join(', ')}`, ...rows.map(renderRow)]),
  ].join('\n');
}
