import { stat } from 'node:fs/promises';
import type { HarnessId, ModelCall, Task, TaskHarnessSession, TaskRun } from '../core/types.ts';
import { priceCallWithRates } from '../pricing/price.ts';
import { PRICE_TABLE_VERSION } from '../pricing/rates.ts';
import { ingest } from '../store/ingest.ts';
import type { Store, StoredSource } from '../store/store.ts';
import { autopsy, type Autopsy, type AutopsyCall, type CostLine } from '../waste/index.ts';
import { projectPath, readProvenance } from './provenance.ts';
import type { TaskReader } from './task-reader.ts';

export interface LogRoots {
  claudeRoot?: string;
  codexRoot?: string;
}

interface TaskOptions extends LogRoots {
  threadId: string;
  store: Store;
  t3: TaskReader;
  includeChildren?: boolean;
  ingestFirst?: boolean;
}

interface RunReport extends Pick<TaskRun, 'id' | 'ordinal' | 'harness' | 'driver' | 'model'> {
  threadId: string;
  sessions: TaskHarnessSession[];
  callCount: number;
}

interface ReportCall extends Pick<ModelCall, 'harness' | 'model' | 'callKey' | 'sessionId' | 'timestamp'> {
  runId: string | null;
}

interface Coverage {
  runsWithoutSessions: { threadId: string; runId: string; ordinal: number }[];
  sessionsWithoutCalls: TaskHarnessSession[];
  unpricedCalls: { reason: string; model: string | null; callCount: number }[];
  missingThreads: string[];
  unlinkedUnassignedItems: { threadId: string; itemId: string }[];
}

export interface TaskAutopsy {
  task: Pick<Task, 'id' | 'title' | 'projectPath' | 'createdAt'>;
  runs: RunReport[];
  children: string[];
  autopsy: Omit<Autopsy, 'lines'> & {
    priceTableVersion: string;
    totalCost: number | null;
    calls: ReportCall[];
    lines: (CostLine & { harness: HarnessId })[];
  };
  coverage: Coverage;
}

function sessionKey(session: TaskHarnessSession): string {
  return `${session.harness}:${session.sessionId}`;
}

function collectThreads(root: Task, t3: TaskReader, includeChildren: boolean) {
  const tasks = [root];
  const children: string[] = [];
  const missingThreads: string[] = [];
  const seen = new Set([root.id]);
  if (includeChildren) {
    for (const task of tasks) {
      for (const { threadId } of t3.getTaskLineage(task.id)?.children ?? []) {
        if (seen.has(threadId)) continue;
        seen.add(threadId);
        children.push(threadId);
        const child = t3.getTask(threadId);
        if (child === null) missingThreads.push(threadId);
        else tasks.push(child);
      }
    }
  }
  return { tasks, children, missingThreads };
}

function indexSessionChildren(store: Store): Map<string, TaskHarnessSession[]> {
  const children = new Map<string, TaskHarnessSession[]>();
  for (const { harness, sessionId, parentSessionId } of store.listSessions()) {
    if (parentSessionId === null) continue;
    const key = sessionKey({ harness, sessionId: parentSessionId });
    const siblings = children.get(key) ?? [];
    siblings.push({ harness, sessionId });
    children.set(key, siblings);
  }
  return children;
}

function sessionClosure(roots: TaskHarnessSession[], children: Map<string, TaskHarnessSession[]>): TaskHarnessSession[] {
  const queue = [...roots];
  const seen = new Map<string, TaskHarnessSession>();
  for (const session of queue) {
    const key = sessionKey(session);
    if (seen.has(key)) continue;
    seen.set(key, session);
    for (const child of children.get(key) ?? []) queue.push(child);
  }
  return [...seen.values()];
}

function runForCall(call: ModelCall, runs: TaskRun[]): string | null {
  if (runs.length === 1) return runs[0]!.id;
  if (runs.length === 0) return null;
  const time = Date.parse(call.timestamp);
  const matches = runs.filter(({ startedAt, completedAt }) => startedAt !== null && completedAt !== null &&
    Date.parse(startedAt) <= time && time <= Date.parse(completedAt));
  return matches.length === 1 ? matches[0]!.id : null;
}

async function sourceStillMatches({ file, size, mtimeMs }: StoredSource): Promise<boolean> {
  try {
    const current = await stat(file);
    return current.size === size && current.mtimeMs === mtimeMs;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

async function attachCalibrationMetadata(
  calls: AutopsyCall[], store: Store, calibrations: ReturnType<Store['listCalibrations']>,
): Promise<void> {
  const candidates = new Set(calibrations.map(({ harness, model }) => JSON.stringify([harness, model])));
  const files = new Map<string, AutopsyCall[]>();
  for (const call of calls) {
    if (!candidates.has(JSON.stringify([call.harness, call.model]))) continue;
    const group = files.get(call.source.file) ?? [];
    group.push(call);
    files.set(call.source.file, group);
  }
  for (const [file, group] of files) {
    const source = store.getSource(file);
    if (source === null || !await sourceStillMatches(source)) continue;
    const provenance = await readProvenance(group[0]!.harness, file, new Set(group.map(call => call.source.line)));
    if (!await sourceStillMatches(source)) continue;
    for (const call of group) {
      const metadata = provenance.get(call.source.line);
      call.harnessVersion = metadata?.harnessVersion ?? null;
      if (metadata?.projectPath != null) call.projectPath = metadata.projectPath;
    }
  }
}

export async function buildTaskAutopsy({
  threadId, store, t3, includeChildren = true, ingestFirst = true, ...roots
}: TaskOptions): Promise<TaskAutopsy> {
  if (ingestFirst) await ingest({ store, ...roots });
  const root = t3.getTask(threadId);
  if (root === null) throw new Error(`Task ${threadId} was not found.`);
  const { tasks, children, missingThreads } = collectThreads(root, t3, includeChildren);
  const sessionChildren = indexSessionChildren(store);
  const sessions = new Map<string, TaskHarnessSession>();
  const runs: RunReport[] = [];
  const owners = new Map<string, TaskRun[]>();
  const projects = new Map<string, Set<string | null>>();
  const coverage: Coverage = {
    runsWithoutSessions: [], sessionsWithoutCalls: [], unpricedCalls: [], missingThreads, unlinkedUnassignedItems: [],
  };

  function remember(refs: TaskHarnessSession[], task: Task, run?: TaskRun): void {
    for (const ref of refs) {
      const key = sessionKey(ref);
      sessions.set(key, ref);
      const paths = projects.get(key) ?? new Set();
      paths.add(task.projectPath === null ? null : projectPath(task.projectPath));
      projects.set(key, paths);
      if (run) {
        const candidates = owners.get(key) ?? [];
        candidates.push(run);
        owners.set(key, candidates);
      }
    }
  }

  for (const task of tasks) {
    for (const run of task.runs) {
      const { id, ordinal, harness, driver, model } = run;
      const refs = sessionClosure(run.harnessSessions, sessionChildren);
      if (refs.length === 0) coverage.runsWithoutSessions.push({ threadId: task.id, runId: id, ordinal });
      remember(refs, task, run);
      runs.push({ id, ordinal, threadId: task.id, harness, driver, model, sessions: refs, callCount: 0 });
    }
    if (task.unassignedItems.length > 0) {
      const linked = t3.getUnassignedSessions?.(task.id) ?? [];
      const linkedIds = new Set(linked.map(({ itemId }) => itemId));
      remember(sessionClosure(linked.map(({ session }) => session), sessionChildren), task);
      for (const item of task.unassignedItems) {
        if (!linkedIds.has(item.id)) coverage.unlinkedUnassignedItems.push({ threadId: task.id, itemId: item.id });
      }
    }
  }

  const calls: AutopsyCall[] = [];
  const runReports = new Map(runs.map(run => [run.id, run]));
  const reportCalls = new Map<ModelCall, ReportCall>();
  for (const [key, session] of sessions) {
    const stored = store.readCalls(session);
    if (stored.length === 0) coverage.sessionsWithoutCalls.push(session);
    const paths = projects.get(key);
    const path = paths?.size === 1 ? paths.values().next().value ?? null : null;
    for (const call of stored) {
      const runId = runForCall(call, owners.get(key) ?? []);
      const run = runId === null ? undefined : runReports.get(runId);
      if (run) run.callCount++;
      const { harness, model, callKey, sessionId, timestamp } = call;
      reportCalls.set(call, { harness, model, callKey, sessionId, timestamp, runId });
      calls.push(Object.assign(call, { projectPath: path }));
    }
  }

  const calibrations = store.listCalibrations();
  await attachCalibrationMetadata(calls, store, calibrations);
  const unpriced = new Map<string, Coverage['unpricedCalls'][number]>();
  const orderedCalls: ReportCall[] = [];
  let totalNanodollars = 0n;
  const result = autopsy(calls, calibrations, {}, (call) => {
    orderedCalls.push(reportCalls.get(call)!);
    const { price, ratesPerMTok, totalNanodollars: callCost } = priceCallWithRates(call);
    if (callCost === null) {
      const reason = price.reason ?? 'unknown-cost';
      const key = JSON.stringify([reason, call.model]);
      const gap = unpriced.get(key) ?? { reason, model: call.model, callCount: 0 };
      gap.callCount++;
      unpriced.set(key, gap);
    } else {
      totalNanodollars += callCost;
    }
    return { ratesPerMTok, rateId: price.rateId };
  });

  // The engine emits all lines for a call together and always ends it with C-BASE.
  let index = 0;
  const lines = result.lines.map(line => {
    const { harness } = orderedCalls[index]!;
    if (line.ruleId === 'C-BASE') index++;
    return { ...line, harness };
  });
  coverage.unpricedCalls = [...unpriced.values()];
  const totalCost = Object.values(coverage).some(gaps => gaps.length > 0)
    ? null : Number(`${totalNanodollars}e-9`);
  const { id, title, projectPath: rootPath, createdAt } = root;
  return {
    task: { id, title, projectPath: rootPath, createdAt },
    runs, children,
    autopsy: { ...result, lines, calls: orderedCalls, priceTableVersion: PRICE_TABLE_VERSION, totalCost },
    coverage,
  };
}
