import type { RunResult } from '../bench/runner.ts';
import { addDollars, dollarsPerToken, toUsd, zeroDollars } from '../waste/money.ts';

export const methodologyVersion = '0.1.0';
type TaskVersion = Pick<RunResult, 'taskId' | 'taskVersion'>;
type Configuration = Pick<RunResult, 'harness' | 'model'>;
type Attempt = RunResult & { runId?: string };

export interface IndexManifest {
  tasks: { id: string; version: number }[];
  harnesses: { id: Configuration['harness']; model: Configuration['model'] }[];
}

export interface IndexResultSet {
  dir: string;
  manifest: IndexManifest;
  results: readonly Attempt[];
}

interface IndexTask extends TaskVersion {
  attempts: number;
  passes: number;
  checkerErrors: number;
  successRate: number | null;
  costPerSuccess: number | null;
  knownCostLowerBound: number | null;
  wasteShare: number | null;
  wasteShareIsPartial: boolean;
  medianWallTimeMs: number | null;
}

interface IndexEntry extends Configuration {
  status: 'eligible' | 'incomplete' | 'ineligible';
  rank: number | null;
  coverage: number | null;
  successRate: number | null;
  indexCost: number | null;
  knownCostLowerBound: number | null;
  wasteShare: number | null;
  wasteShareIsPartial: boolean;
  tasks: IndexTask[];
}

type Versions = ReturnType<typeof versions>;
interface IndexGroup extends Versions {
  taskVersions: TaskVersion[];
  status: 'comparable' | 'mixed-versions';
  ranked: IndexEntry[];
  partialCoverage: IndexEntry[];
  unranked: IndexEntry[];
}

export interface IndexSnapshot extends Versions {
  methodologyVersion: typeof methodologyVersion;
  groups: IndexGroup[];
}

interface EntryAttempts extends Configuration {
  attempts: Map<string, Attempt>;
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const configurationKey = ({ harness, model }: Configuration) => JSON.stringify([harness, model]);
const taskKey = ({ taskId, taskVersion }: TaskVersion) => JSON.stringify([taskId, taskVersion]);
const compareTasks = (a: TaskVersion, b: TaskVersion) => compare(a.taskId, b.taskId) || a.taskVersion - b.taskVersion;
const sortedUnique = (items: string[]) => [...new Set(items)].sort(compare);

function groupBy<T, Key>(values: T[], keyOf: (value: T) => Key): Map<Key, T[]> {
  const groups = new Map<Key, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key) ?? [];
    group.push(value);
    groups.set(key, group);
  }
  return groups;
}

function versions(attempts: Attempt[]) {
  const harnessVersions: Partial<Record<Configuration['harness'], (string | null)[]>> = {};
  for (const harness of ['claude-code', 'codex'] as const) {
    const rows = attempts.filter(attempt => attempt.harness === harness);
    if (rows.length === 0) continue;
    const known = sortedUnique(rows.flatMap(attempt => attempt.harnessVersion ?? []));
    harnessVersions[harness] = rows.some(attempt => attempt.harnessVersion === null) ? [...known, null] : known;
  }
  const dates = attempts.map(attempt => new Date(attempt.startedAt).toISOString()).sort(compare);
  return {
    taxonomyVersions: sortedUnique(attempts.map(attempt => attempt.taxonomyVersion)),
    priceTableVersions: sortedUnique(attempts.map(attempt => attempt.priceTableVersion)),
    toolVersions: sortedUnique(attempts.map(attempt => attempt.toolVersion)),
    harnessVersions,
    attemptDateRange: dates.length === 0 ? null : { from: dates[0]!, to: dates.at(-1)! },
  };
}

function wasteTotals(attempt: Attempt) {
  return Object.entries(attempt.waste).filter(([rule]) => rule.startsWith('W-')).sort(([a], [b]) => compare(a, b));
}

function decimalDollars(value: number) {
  // Offset the per-million scale to use the same decimal representation for dollars.
  const { units, scale } = dollarsPerToken(value);
  return { units, scale: scale - 6 };
}

function accounting(attempts: Attempt[]) {
  let total = zeroDollars;
  let known = zeroDollars;
  let waste = zeroDollars;
  let complete = true;
  let wasteShareIsPartial = false;
  for (const attempt of attempts) {
    known = addDollars(known, decimalDollars(attempt.knownCost));
    if (attempt.cost === null) complete = false;
    else total = addDollars(total, decimalDollars(attempt.cost));
    for (const [, rule] of wasteTotals(attempt)) {
      waste = addDollars(waste, decimalDollars(rule.knownCost));
      if (rule.cost.total === null) wasteShareIsPartial = true;
    }
  }
  const totalCost = complete ? toUsd(total) : null;
  return {
    totalCost,
    knownCostLowerBound: complete ? null : toUsd(known),
    wasteShare: totalCost === null || totalCost === 0 ? null : toUsd(waste) / totalCost,
    wasteShareIsPartial,
  };
}

function taskMetrics(task: TaskVersion, attempts: Attempt[]): IndexTask {
  const passes = attempts.filter(attempt => attempt.pass && attempt.checkerError === null).length;
  const checkerErrors = attempts.filter(attempt => attempt.checkerError !== null).length;
  const { totalCost, knownCostLowerBound, wasteShare, wasteShareIsPartial } = accounting(attempts);
  const valid = attempts.length > 0 && checkerErrors === 0;
  const times = attempts.map(attempt => attempt.durationMs).sort((a, b) => a - b);
  return {
    ...task,
    attempts: attempts.length,
    passes,
    checkerErrors,
    successRate: valid ? passes / attempts.length : null,
    costPerSuccess: valid && passes > 0 && totalCost !== null ? totalCost / passes : null,
    knownCostLowerBound,
    wasteShare: valid ? wasteShare : null,
    wasteShareIsPartial: valid && wasteShareIsPartial,
    medianWallTimeMs: valid ? (times[Math.floor((times.length - 1) / 2)]! + times[Math.floor(times.length / 2)]!) / 2 : null,
  };
}

function entryMetrics({ harness, model, attempts }: EntryAttempts, taskVersions: TaskVersion[]): IndexEntry {
  const rows = [...attempts.values()];
  const byTask = groupBy(rows, taskKey);
  const tasks = taskVersions.map(task => taskMetrics(task, byTask.get(taskKey(task)) ?? []));
  const valid = tasks.every(task => task.attempts >= 3 && task.checkerErrors === 0);
  const { knownCostLowerBound, wasteShare, wasteShareIsPartial } = accounting(rows);
  const incomplete = knownCostLowerBound !== null;
  const successful = tasks.filter(task => task.passes > 0);
  const costs = successful.flatMap(task => task.costPerSuccess ?? []);
  // The geometric mean uses floating-point logarithms and is rounded to 1e-8 USD.
  const indexCost = !valid || incomplete || costs.length === 0 ? null : costs.includes(0) ? 0
    : Number(Math.exp(costs.reduce((sum, cost) => sum + Math.log(cost), 0) / costs.length).toFixed(8));
  return {
    harness, model, tasks, indexCost, knownCostLowerBound, rank: null,
    status: incomplete ? 'incomplete' : valid ? 'eligible' : 'ineligible',
    coverage: valid ? successful.length / tasks.length : null,
    successRate: valid ? tasks.reduce((sum, task) => sum + task.successRate!, 0) / tasks.length : null,
    wasteShare: valid ? wasteShare : null,
    wasteShareIsPartial: valid && wasteShareIsPartial,
  };
}

function attemptFacts(attempt: Attempt): string {
  return JSON.stringify([
    taskKey(attempt), configurationKey(attempt), attempt.startedAt, attempt.repetition, attempt.harnessVersion,
    attempt.taxonomyVersion, attempt.priceTableVersion, attempt.toolVersion,
    attempt.pass, attempt.checkerError, attempt.durationMs, attempt.cost, attempt.knownCost,
    wasteTotals(attempt).map(([rule, tally]) => [rule, tally.cost.total, tally.knownCost]),
  ]);
}

export function buildIndex(resultSets: readonly IndexResultSet[]): IndexSnapshot {
  const unique = new Map<string, { attempt: Attempt; facts: string }>();
  const cohorts = new Map<string, { taskVersions: TaskVersion[]; entries: Map<string, EntryAttempts> }>();

  function addEntry(taskVersions: TaskVersion[], config: Configuration, attempts: [string, Attempt][]): void {
    const key = JSON.stringify(taskVersions);
    const group = cohorts.get(key) ?? { taskVersions, entries: new Map<string, EntryAttempts>() };
    cohorts.set(key, group);
    const configKey = configurationKey(config);
    const entry = group.entries.get(configKey) ?? { harness: config.harness, model: config.model, attempts: new Map() };
    group.entries.set(configKey, entry);
    for (const [id, attempt] of attempts) entry.attempts.set(id, attempt);
  }

  for (const { dir, manifest, results } of resultSets) {
    const taskVersions = manifest.tasks.map(({ id, version }) => ({ taskId: id, taskVersion: version })).sort(compareTasks);
    const declared = new Set(taskVersions.map(taskKey));
    const rows: [string, Attempt][] = results.map(attempt => {
      const facts = attemptFacts(attempt);
      // Schema 1 archives omit the archive UUID from results.jsonl. The first session is the
      // benchmark session. An attempt without a session can only be matched by its recorded facts.
      const session = attempt.sessionIds[0];
      const id = JSON.stringify(attempt.runId !== undefined ? ['run', attempt.runId]
        : session !== undefined ? ['session', attempt.harness, session] : ['attempt', facts]);
      const prior = unique.get(id);
      if (prior !== undefined && prior.facts !== facts) throw new Error(`Conflicting duplicate benchmark attempt in ${dir}.`);
      unique.set(id, { attempt, facts });
      return [id, attempt];
    });
    for (const { id, model } of manifest.harnesses) addEntry(taskVersions, { harness: id, model }, []);
    for (const configRows of groupBy(rows, ([, attempt]) => configurationKey(attempt)).values()) {
      const config = configRows[0]![1];
      const current = configRows.filter(([, attempt]) => declared.has(taskKey(attempt)));
      if (current.length > 0) addEntry(taskVersions, config, current);
      if (current.length === configRows.length) continue;

      // Older invocations remain in results.jsonl after the manifest is replaced. As in the
      // benchmark summary, infer their observed task sets with one version per task.
      const byTask = groupBy(configRows, ([, attempt]) => attempt.taskId);
      const taskIds = [...byTask.keys()].sort(compare);
      const chosen: TaskVersion[] = [];
      const chosenRows: [string, Attempt][] = [];
      function addHistoricalCohorts(index: number): void {
        const taskId = taskIds[index];
        if (taskId === undefined) {
          if (chosen.some(task => !declared.has(taskKey(task)))) addEntry([...chosen], config, chosenRows);
          return;
        }
        const byVersion = groupBy(byTask.get(taskId)!, ([, attempt]) => attempt.taskVersion);
        for (const [taskVersion, attempts] of byVersion) {
          const length = chosenRows.length;
          chosen.push({ taskId, taskVersion });
          for (const row of attempts) chosenRows.push(row);
          addHistoricalCohorts(index + 1);
          chosen.pop();
          chosenRows.length = length;
        }
      }
      addHistoricalCohorts(0);
    }
  }

  const groups = [...cohorts].sort(([a], [b]) => compare(a, b)).map(([, { taskVersions, entries }]): IndexGroup => {
    const configurations = [...entries].sort(([a], [b]) => compare(a, b)).map(([, entry]) => entry);
    const metadata = versions(configurations.flatMap(entry => [...entry.attempts.values()]));
    const mixed = metadata.taxonomyVersions.length > 1 || metadata.priceTableVersions.length > 1;
    const ranked: IndexEntry[] = [];
    const partialCoverage: IndexEntry[] = [];
    const unranked: IndexEntry[] = [];
    for (const config of configurations) {
      const entry = entryMetrics(config, taskVersions);
      if (entry.status !== 'eligible') unranked.push(entry);
      else if (entry.coverage !== 1) partialCoverage.push(entry);
      else if (mixed) unranked.push(entry);
      else ranked.push(entry);
    }
    ranked.sort((a, b) => a.indexCost! - b.indexCost!);
    for (const [index, entry] of ranked.entries()) entry.rank = index + 1;
    return { ...metadata, taskVersions, status: mixed ? 'mixed-versions' : 'comparable', ranked, partialCoverage, unranked };
  });
  return { methodologyVersion, ...versions([...unique.values()].map(({ attempt }) => attempt)), groups };
}
