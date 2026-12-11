import { label } from '../app/report.ts';
import type { IndexSnapshot } from './build.ts';

type Entry = IndexSnapshot['groups'][number]['ranked'][number];
const percent = (value: number | null) => value === null ? 'unknown' : `${(value * 100).toFixed(1)}%`;
const usd = (value: number | null) => value === null ? 'unknown' : `$${value.toFixed(8)}`;

function table(entries: Entry[]): string[] {
  const rows = [['Rank', 'Harness / model', 'Coverage', 'Success rate', 'Index cost', 'W-* share', 'Status']];
  for (const entry of entries) {
    const problems = entry.tasks.flatMap(task => {
      const name = `${label(task.taskId)} v${task.taskVersion}`;
      return [
        ...(task.attempts < 3 ? [`${name} ${task.attempts}/3 attempts`] : []),
        ...(task.checkerErrors > 0 ? [`${name} checker error`] : []),
      ];
    });
    const status = [
      entry.status,
      ...(entry.knownCostLowerBound === null ? [] : [`known cost >= ${usd(entry.knownCostLowerBound)}`]),
      ...problems,
    ].join(', ');
    rows.push([
      entry.rank === null ? '-' : String(entry.rank), `${entry.harness} / ${label(entry.model ?? 'default')}`,
      percent(entry.coverage), percent(entry.successRate), usd(entry.indexCost),
      percent(entry.wasteShare) + (entry.wasteShare !== null && entry.wasteShareIsPartial ? ' (partial)' : ''),
      status,
    ]);
  }
  const widths = rows[0]!.map((_, i) => rows.reduce((width, row) => Math.max(width, row[i]!.length), 0));
  return rows.map(row => row.map((value, i) => i === row.length - 1 ? value : value.padEnd(widths[i]!)).join('  '));
}

export function renderIndex(snapshot: IndexSnapshot, json = false): string {
  if (json) return JSON.stringify(snapshot);
  return [
    `Token Autopsy Index v${snapshot.methodologyVersion}`,
    ...(snapshot.attemptDateRange === null ? ['No benchmark attempts found.'] :
      [`Attempts from ${snapshot.attemptDateRange.from} through ${snapshot.attemptDateRange.to}`]),
    ...snapshot.groups.flatMap(group => [
      '',
      `Corpus ${group.taskVersions.map(task => `${label(task.taskId)} v${task.taskVersion}`).join(', ')}` +
        (group.status === 'mixed-versions' ? ' (mixed-versions)' : ''),
      `Taxonomy ${label(group.taxonomyVersions.join(', ') || 'unknown')} | ` +
        `Prices ${label(group.priceTableVersions.join(', ') || 'unknown')} | ` +
        `Tool ${label(group.toolVersions.join(', ') || 'unknown')}`,
      ...Object.entries(group.harnessVersions).map(([harness, versions]) =>
        `${harness} versions ${versions.map(version => label(version ?? 'unknown')).join(', ')}`),
      ...(group.ranked.length === 0 ? [] : ['', 'Ranked', ...table(group.ranked)]),
      ...(group.partialCoverage.length === 0 ? [] : ['', 'Partial coverage', ...table(group.partialCoverage)]),
      ...(group.unranked.length === 0 ? [] : ['', 'Unranked', ...table(group.unranked)]),
    ]),
  ].join('\n');
}
