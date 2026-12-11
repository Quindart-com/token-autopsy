import type { CostLine, RuleId, TokenAmounts } from '../waste/index.ts';
import type { TaskAutopsy } from './task.ts';

const rules = {
  'C-BASE': { bound: 'exact', definition: 'Reported usage left after the waste rules are applied.' },
  'W-SPAWN': { bound: 'lower-bound', definition: 'Usage from sub-agents given the same instructions as an earlier spawn.' },
  'W-TOOLFAIL': { bound: 'lower-bound', definition: 'The share of issuing-call output attributable to failed tools.' },
  'W-RESEND': { bound: 'lower-bound', definition: 'Previously sent context paid at the uncached or cache-write rate.' },
  'W-SYSPROMPT': { bound: 'exact', definition: 'The calibrated fixed prompt prefix above the configured threshold.' },
} as const satisfies Record<RuleId, { bound: CostLine['bound']; definition: string }>;

const number = new Intl.NumberFormat('en-US');
export const count = (value: number | null) => value === null ? 'unknown' : number.format(value);
export const money = (value: number | null) => value === null ? 'unknown' : `$${value.toFixed(4)}`;
const percent = (value: number | null) => value === null ? 'unknown' : `${(100 * value).toFixed(2)}%`;

export function label(value: string | null): string {
  return value === null ? 'unknown' : value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
}

function tokenTotal(amounts: TokenAmounts): number | null {
  let total = 0;
  for (const value of Object.values(amounts)) {
    if (value === null) return null;
    total += value;
  }
  return total;
}

function knownLineCost(line: CostLine): number {
  const { total, ...classes } = line.cost;
  if (total !== null) return total;
  let knownCost = 0;
  for (const cost of Object.values(classes)) if (cost !== null) knownCost += cost;
  return knownCost;
}

function lineTokens(line: CostLine): number | null {
  const tokens = tokenTotal(line.tokens);
  return tokens === 0 && line.cost.total === null ? null : tokens;
}

function share(cost: number | null, total: number | null): number | null {
  return cost === null || total === null || total <= 0 ? null : cost / total;
}

function summaries({ autopsy }: TaskAutopsy) {
  const unknownAllocations = new Set(autopsy.lines.filter(line => lineTokens(line) === null).map(line => line.ruleId));
  return (Object.keys(rules) as RuleId[]).map(ruleId => {
    const totals = autopsy.totals.byRule[ruleId];
    return {
      ruleId, ...rules[ruleId], tokens: unknownAllocations.has(ruleId) ? null : tokenTotal(totals.tokens),
      cost: totals.cost.total, knownCost: totals.knownCost, share: share(totals.cost.total, autopsy.totalCost),
    };
  });
}

type ReportLine = TaskAutopsy['autopsy']['lines'][number];

function runSections(report: TaskAutopsy) {
  const lines = new Map<string, ReportLine[]>();
  const key = ({ harness, sessionId, callKey }: Pick<ReportLine, 'harness' | 'sessionId' | 'callKey'>) =>
    JSON.stringify([harness, sessionId, callKey]);
  for (const line of report.autopsy.lines) {
    const id = key(line);
    const current = lines.get(id) ?? [];
    current.push(line);
    lines.set(id, current);
  }
  const callsByRun = new Map<string | null, typeof report.autopsy.calls>();
  for (const call of report.autopsy.calls) {
    const group = callsByRun.get(call.runId) ?? [];
    group.push(call);
    callsByRun.set(call.runId, group);
  }

  const sections = report.runs.map(run => ({
    title: `Run ${run.ordinal} (${label(run.id)})${run.threadId === report.task.id ? '' : ` of child ${label(run.threadId)}`}`,
    calls: callsByRun.get(run.id) ?? [],
  }));
  if (callsByRun.has(null)) sections.push({ title: 'Calls without a unique run', calls: callsByRun.get(null)! });
  return sections.map(({ title, calls }) => {
    const groups = new Map<string, { title: string; calls: { heading: string; lines: ReportLine[] }[] }>();
    for (const call of calls) {
      const groupKey = JSON.stringify([call.harness, call.model]);
      const group = groups.get(groupKey) ?? { title: `${call.harness} / ${label(call.model)}`, calls: [] };
      group.calls.push({
        heading: `Call ${label(call.callKey)} · session ${label(call.sessionId)} · ${label(call.timestamp)}`,
        lines: lines.get(key(call)) ?? [],
      });
      groups.set(groupKey, group);
    }
    return { title, groups: [...groups.values()] };
  });
}

function gaps({ coverage }: Pick<TaskAutopsy, 'coverage'>): string[] {
  return [
    ...coverage.runsWithoutSessions.map(({ threadId, runId }) =>
      `Run ${label(runId)} in thread ${label(threadId)} has no harness session. Cost unknown.`),
    ...coverage.sessionsWithoutCalls.map(({ harness, sessionId }) =>
      `${harness} session ${label(sessionId)} has no stored calls. Log missing or no canonical calls.`),
    ...coverage.unpricedCalls.map(({ model, reason, callCount }) =>
      `${count(callCount)} unpriced call(s) for ${label(model)} (${label(reason)}).`),
    ...coverage.missingThreads.map(threadId => `Child thread ${label(threadId)} is missing. Cost unknown.`),
    ...coverage.unlinkedUnassignedItems.map(({ threadId, itemId }) =>
      `Unassigned item ${label(itemId)} in thread ${label(threadId)} has no harness session.`),
  ];
}

function lineLabel(line: CostLine): string {
  const { threshold, calibrationSource, failedToolIds, duplicateOfSessionId } = line.params ?? {};
  const details = [];
  if (threshold !== undefined) details.push(`threshold ${count(threshold)}`);
  if (calibrationSource !== undefined) details.push(`calibration ${label(calibrationSource)}`);
  if (failedToolIds !== undefined) details.push(`failed tools ${failedToolIds.map(label).join(', ')}`);
  if (duplicateOfSessionId !== undefined) details.push(`duplicate of ${label(duplicateOfSessionId)}`);
  return `${line.ruleId}  ${line.bound}  ${count(lineTokens(line))} tokens  ${money(line.cost.total)}` +
    (details.length ? `  (${details.join(', ')})` : '');
}

export function wasteReport(report: TaskAutopsy) {
  const rules = summaries(report).filter(rule => rule.ruleId.startsWith('W-'))
    .sort((a, b) => b.knownCost - a.knownCost);
  const lines = report.autopsy.lines.filter(line => line.ruleId.startsWith('W-'))
    .sort((a, b) => knownLineCost(b) - knownLineCost(a));
  let knownCost = 0;
  let complete = true;
  for (const rule of rules) {
    knownCost += rule.knownCost;
    if (rule.cost === null) complete = false;
  }
  const { totalCost: taskCost, taxonomyVersion, priceTableVersion } = report.autopsy;
  const completeCoverage = !Object.values(report.coverage).some(issues => issues.length > 0);
  return {
    task: report.task, taxonomyVersion, priceTableVersion, rules, lines,
    totals: {
      cost: complete && completeCoverage ? knownCost : null, knownCost, taskCost,
      shareOfTotalCost: share(knownCost, taskCost),
    },
    coverage: report.coverage,
  };
}

export function renderWaste(waste: ReturnType<typeof wasteReport>): string {
  const { totals } = waste;
  const rows = [
    label(waste.task.title), `Taxonomy v${waste.taxonomyVersion} · price table ${waste.priceTableVersion}`,
    `W-*  Waste ${money(totals.cost)} · known waste ${money(totals.knownCost)} · task cost ${money(totals.taskCost)}`,
    `W-*  Share of total cost from known waste ${percent(totals.shareOfTotalCost)}`, '',
    'Rule         Bound         Tokens        Cost',
    ...waste.rules.map(ruleRow),
    ...waste.lines.map(line => `${lineLabel(line)}  ${line.harness}/${label(line.sessionId)}/${label(line.callKey)}`),
  ];
  const missing = gaps(waste);
  if (missing.length) rows.push('', 'Coverage gaps', ...missing.map(gap => `- ${gap}`));
  return rows.join('\n');
}

/** An unknown rule cost still shows its priced part, which is a lower bound on the rule's cost. */
function ruleCost({ cost, knownCost }: ReturnType<typeof summaries>[number]): string {
  return cost === null && knownCost > 0 ? `unknown (≥ ${money(knownCost)} priced)` : money(cost);
}

function ruleRow(rule: ReturnType<typeof summaries>[number]): string {
  const { ruleId, bound, tokens } = rule;
  return `${ruleId.padEnd(13)}${bound.padEnd(14)}${count(tokens).padEnd(14)}${ruleCost(rule)}`;
}

/** A rule that could not be evaluated for a call (e.g. no calibration) is reported once in Notes, not per call. */
function isPlaceholder(line: CostLine): boolean {
  const tokens = lineTokens(line);
  return line.ruleId !== 'C-BASE' && line.cost.total === null && (tokens === null || tokens === 0);
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

function escapeMarkdown(text: string): string {
  return escapeHtml(text).replace(/[\\`*_~|!\[\]()#]/g, '\\$&');
}

export function renderReport(report: TaskAutopsy, markdown = false): string {
  const { task, autopsy } = report;
  const text = markdown ? escapeMarkdown : (value: string) => value;
  const rows = [
    `${markdown ? '# ' : ''}${text(label(task.title))} [${text(label(task.id))}]`,
    `Taxonomy v${autopsy.taxonomyVersion} · price table ${autopsy.priceTableVersion}`,
    `Total cost ${money(autopsy.totalCost)} · known cost ${money(autopsy.totals.overall.knownCost)}`, '',
    ...(markdown ? ['| Rule | Bound | Tokens | Cost |', '| --- | --- | ---: | ---: |']
      : ['Rule         Bound         Tokens        Cost']),
  ];
  for (const rule of summaries(report)) {
    rows.push(markdown ? `| ${rule.ruleId} | ${rule.bound} | ${count(rule.tokens)} | ${ruleCost(rule)} |` : ruleRow(rule));
  }
  for (const section of runSections(report)) {
    rows.push('', `${markdown ? '## ' : ''}${text(section.title)}`);
    if (!section.groups.length) rows.push('', 'No calls assigned.');
    for (const group of section.groups) {
      rows.push('', `${markdown ? '### ' : '  '}${text(group.title)}`);
      for (const call of group.calls) {
        rows.push(`${markdown ? '\n' : '    '}${text(call.heading)}`, ...(markdown ? [''] : []));
        for (const line of call.lines.filter(entry => !isPlaceholder(entry))) {
          rows.push(markdown ? `- ${text(lineLabel(line))}` : `      ${lineLabel(line)}`);
        }
      }
    }
  }
  const coverage = gaps(report);
  rows.push('', `${markdown ? '## ' : ''}Coverage gaps`, '', ...(coverage.length
    ? coverage.map(gap => `- ${text(gap)}`) : ['None.']));
  if (autopsy.notes.length) {
    rows.push('', `${markdown ? '## ' : ''}Notes`, '', ...autopsy.notes.map(note => `- ${text(label(note))}`));
  }
  return rows.join('\n');
}

export function renderHtml(report: TaskAutopsy): string {
  const esc = escapeHtml;
  const { task, autopsy } = report;
  const ruleRows = summaries(report).map(rule => {
    const value = percent(rule.share);
    const bar = rule.share === null ? value : `<meter min="0" max="1" value="${rule.share}" aria-label="${rule.ruleId} share"></meter> ${value}`;
    return `<tr><th scope="row">${rule.ruleId}</th><td>${esc(rule.definition)}</td><td>${rule.bound}</td>
      <td>${count(rule.tokens)}</td><td>${money(rule.cost)}</td><td>${bar}</td></tr>`;
  });
  const groups = runSections(report).map(section => `<section><h2>${esc(section.title)}</h2>${
    section.groups.length === 0 ? '<p>No calls assigned.</p>' : section.groups.map(group =>
      `<h3>${esc(group.title)}</h3>${group.calls.map(call =>
        `<details open><summary>${esc(call.heading)}</summary><ul>${call.lines.map(line => `<li>${esc(lineLabel(line))}</li>`).join('')}</ul></details>`
      ).join('')}`).join('')
  }</section>`);
  const list = (items: string[]) => `<ul>${items.map(item => `<li>${esc(label(item))}</li>`).join('')}</ul>`;
  const coverage = gaps(report);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(label(task.title))} · Token Autopsy</title><style>
:root{color-scheme:light dark;--ink:#18232c;--page:#fff;--border:#d1d9df;--row:#f2f5f7}
@media(prefers-color-scheme:dark){:root{--ink:#edf2f5;--page:#141c23;--border:#465461;--row:#212c35}}
body{font:1rem/1.55 system-ui,sans-serif;margin:0;background:var(--page);color:var(--ink)}
main{max-width:76rem;margin:auto;padding:clamp(1rem,4vw,3rem);overflow-wrap:anywhere}
h1,h2,h3{line-height:1.2}section{margin-block:2rem}table{border-collapse:collapse;width:100%}
.table{overflow:auto}th,td{text-align:left;padding:.55rem;border-bottom:1px solid var(--border)}
thead,details{background:var(--row)}meter{width:5rem}details{margin:.5rem 0;padding:.6rem .8rem}
summary{cursor:pointer}td:nth-child(n+3){white-space:nowrap}
</style></head><body><main>
<h1>${esc(label(task.title))}</h1>
<p>Taxonomy v${autopsy.taxonomyVersion} · price table ${autopsy.priceTableVersion}</p>
<p>Total cost ${money(autopsy.totalCost)} · known cost ${money(autopsy.totals.overall.knownCost)}</p>
<section><h2>Taxonomy rules</h2><div class="table"><table><thead><tr><th>Rule</th><th>Definition</th>
<th>Bound</th><th>Tokens</th><th>Cost</th><th>Share of total</th></tr></thead><tbody>
${ruleRows.join('\n')}</tbody></table></div></section>
${groups.join('\n')}
<section><h2>Coverage gaps</h2>${coverage.length ? list(coverage) : '<p>None.</p>'}</section>
${autopsy.notes.length ? `<section><h2>Notes</h2>${list(autopsy.notes)}</section>` : ''}
</main></body></html>`;
}
