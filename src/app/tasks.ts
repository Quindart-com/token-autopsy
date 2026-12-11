import type { T3Reader } from '../adapters/t3/reader.ts';
import { ingest } from '../store/ingest.ts';
import type { Store } from '../store/store.ts';
import { buildTaskAutopsy, type LogRoots } from './task.ts';
import type { TaskReader } from './task-reader.ts';

interface ListOptions extends LogRoots {
  store: Store;
  t3: TaskReader & Pick<T3Reader, 'listTasks'>;
  limit?: number;
  since?: string;
}

export async function listTasks({ store, t3, limit = 20, since, ...roots }: ListOptions) {
  const tasks = t3.listTasks({ limit, ...(since === undefined ? {} : { since }) });
  if (tasks.length > 0) await ingest({ store, ...roots });
  const summaries = [];
  for (const task of tasks) {
    const report = await buildTaskAutopsy({ store, t3, threadId: task.id, ingestFirst: false });
    const harnesses = new Set(report.runs.flatMap(run => [
      ...(run.harness === null ? [] : [run.harness]), ...run.sessions.map(session => session.harness),
    ]));
    for (const call of report.autopsy.calls) harnesses.add(call.harness);
    for (const session of report.coverage.sessionsWithoutCalls) harnesses.add(session.harness);
    summaries.push({
      ...task, totalCost: report.autopsy.totalCost, knownCost: report.autopsy.totals.overall.knownCost,
      callCount: report.autopsy.calls.length, harnesses: [...harnesses].sort(),
    });
  }
  return { tasks: summaries };
}
