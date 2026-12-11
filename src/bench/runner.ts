import { randomUUID } from 'node:crypto';
import { appendFile, copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { asRecord } from '../adapters/harness/discover.ts';
import { projectPath, readProvenance } from '../app/provenance.ts';
import type { LogRoots } from '../app/task.ts';
import type { HarnessId } from '../core/types.ts';
import { priceCallWithRates } from '../pricing/price.ts';
import { PRICE_TABLE_VERSION } from '../pricing/rates.ts';
import { ingest } from '../store/ingest.ts';
import type { Store, StoredSource } from '../store/store.ts';
import { autopsy, type AutopsyCall, type CostTotals, type RuleId, type TokenAmounts } from '../waste/index.ts';
import type { BenchTask } from './corpus.ts';
import { snapshotWorkspace, workspaceDiff } from './diff.ts';
import { runProcess, type BenchHarness, type ProcessResult, type ProcessRunner } from './harness.ts';

interface Criterion {
  id: string;
  pass: boolean;
  detail: string;
}

interface CheckResult {
  pass: boolean;
  checkerError: string | null;
  criteria: Criterion[];
}

export interface RunResult extends CheckResult {
  schemaVersion: 1;
  taskId: string;
  taskVersion: number;
  harness: HarnessId;
  harnessVersion: string | null;
  model: string | null;
  repetition: number;
  startedAt: string;
  durationMs: number;
  timedOut: boolean;
  exitCode: number | null;
  sessionIds: string[];
  callCount: number;
  tokens: TokenAmounts;
  cost: number | null;
  knownCost: number;
  waste: Record<RuleId, CostTotals>;
  taxonomyVersion: string;
  priceTableVersion: string;
  toolVersion: string;
}

interface HarnessSelection {
  harness: BenchHarness;
  model: string | null;
}

interface BenchmarkOptions extends LogRoots {
  tasks: readonly BenchTask[];
  harnesses: readonly HarnessSelection[];
  repetitions: number;
  outDir: string;
  store: Store;
  runner?: ProcessRunner;
  commandLine?: readonly string[];
}

function validCriterion(value: unknown): value is Criterion {
  const item = asRecord(value);
  return item !== null && typeof item.id === 'string' && !!item.id &&
    typeof item.pass === 'boolean' && typeof item.detail === 'string' && !!item.detail;
}

function checkResult(process: ProcessResult): CheckResult {
  let report: Record<string, unknown> | null = null;
  try {
    report = asRecord(JSON.parse(process.stdout));
  } catch {
    // The process status and raw output are also recorded in check.json.
  }
  const values: unknown = report?.criteria;
  const criteria = Array.isArray(values) && values.every(validCriterion) ? values as Criterion[] : [];
  let checkerError: string | null = null;
  if (process.timedOut) checkerError = 'Checker timed out.';
  else if (process.exitCode !== 0 && process.exitCode !== 1) {
    checkerError = `Checker exited with ${process.exitCode ?? 'no status'}.`;
  } else if (typeof report?.pass !== 'boolean' || criteria.length === 0 ||
    new Set(criteria.map(item => item.id)).size !== criteria.length ||
    criteria.every(item => item.pass) !== report.pass || report.pass !== (process.exitCode === 0)) {
    checkerError = 'Invalid checker report or exit status.';
  }
  return { pass: checkerError === null && report?.pass === true, checkerError, criteria };
}

async function matchesSource({ file, size, mtimeMs }: StoredSource): Promise<boolean> {
  try {
    const info = await stat(file);
    return info.isFile() && info.size === size && info.mtimeMs === mtimeMs;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

async function collectCalls(store: Store, harness: HarnessId, roots: string[], archive: string) {
  const children = new Map<string, string[]>();
  for (const session of store.listSessions()) {
    if (session.harness !== harness || session.parentSessionId === null) continue;
    const siblings = children.get(session.parentSessionId) ?? [];
    siblings.push(session.sessionId);
    children.set(session.parentSessionId, siblings);
  }

  const sessionIds = new Set(roots);
  const sources = new Map<string, AutopsyCall[]>();
  let complete = sessionIds.size > 0;
  for (const sessionId of sessionIds) {
    const stored = store.readCalls({ harness, sessionId });
    if (stored.length === 0) complete = false;
    for (const child of children.get(sessionId) ?? []) sessionIds.add(child);
    for (const call of stored) {
      const group = sources.get(call.source.file) ?? [];
      group.push(call);
      sources.set(call.source.file, group);
      for (const tool of call.toolCalls) if (tool.spawnedSessionId !== null) sessionIds.add(tool.spawnedSessionId);
    }
  }

  const calls: AutopsyCall[] = [];
  const sessionLogs = join(archive, 'session-logs');
  await mkdir(sessionLogs);
  let logIndex = 0;
  for (const [file, group] of sources) {
    const source = store.getSource(file);
    if (source === null || !await matchesSource(source)) {
      complete = false;
      continue;
    }
    const sourceDir = dirname(file);
    const archiveDir = join(sessionLogs, String(++logIndex));
    const copy = harness === 'claude-code' && basename(sourceDir) === 'subagents'
      ? join(archiveDir, basename(dirname(sourceDir)), 'subagents', basename(file))
      : join(archiveDir, basename(file));
    await mkdir(dirname(copy), { recursive: true });
    try {
      await copyFile(file, copy);
    } catch (error) {
      if (await matchesSource(source)) throw error;
      complete = false;
      continue;
    }
    if (!await matchesSource(source)) {
      await rm(copy, { force: true });
      complete = false;
      continue;
    }
    const provenance = await readProvenance(harness, copy, new Set(group.map(call => call.source.line)));
    for (const call of group) {
      const metadata = provenance.get(call.source.line);
      if (metadata !== undefined) Object.assign(call, metadata);
      calls.push(call);
    }
  }
  return { calls, sessionIds: [...sessionIds], complete };
}

function accountRun(calls: AutopsyCall[], store: Store, complete: boolean) {
  let priced = complete;
  let nanodollars = 0n;
  const account = autopsy(calls, store.listCalibrations(), {}, call => {
    const { price, ratesPerMTok, totalNanodollars } = priceCallWithRates(call);
    if (totalNanodollars === null) priced = false;
    else nanodollars += totalNanodollars;
    return { ratesPerMTok, rateId: price.rateId };
  });
  const { overall, byRule } = account.totals;
  return {
    cost: priced ? Number(`${nanodollars}e-9`) : null,
    knownCost: overall.knownCost,
    tokens: complete ? overall.tokens : {
      inputUncached: null, cacheRead: null, cacheWrite5m: null, cacheWrite1h: null, cacheWriteUntyped: null, output: null,
    },
    waste: byRule,
  };
}

function jsonDocument(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export async function runBenchmark({
  tasks, harnesses, repetitions, outDir, store, runner = runProcess, commandLine = process.argv, ...roots
}: BenchmarkOptions): Promise<RunResult[]> {
  if (!Number.isSafeInteger(repetitions) || repetitions < 1 || tasks.length === 0 || harnesses.length === 0) {
    throw new Error('Expected at least one task and harness and a positive repetition count.');
  }
  const directory = resolve(outDir);
  const toolVersion = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')).version as string;
  const taxonomyVersion = autopsy([], [], {}, () => ({ ratesPerMTok: null, rateId: null })).taxonomyVersion;
  const versions = { taxonomyVersion, priceTableVersion: PRICE_TABLE_VERSION, toolVersion };
  const versionByHarness = new Map<BenchHarness, string | null>();
  for (const { harness } of harnesses) {
    if (!versionByHarness.has(harness)) versionByHarness.set(harness, await harness.version());
  }
  const logRoots = {
    ...roots,
    ...(roots.claudeRoot === undefined && process.env.CLAUDE_CONFIG_DIR
      ? { claudeRoot: join(process.env.CLAUDE_CONFIG_DIR, 'projects') } : {}),
    ...(roots.codexRoot === undefined && process.env.CODEX_HOME ? { codexRoot: join(process.env.CODEX_HOME, 'sessions') } : {}),
  };
  await mkdir(directory, { recursive: true });
  const pendingManifest = join(directory, `.manifest-${randomUUID()}.json`);
  try {
    await writeFile(pendingManifest, jsonDocument({
      schemaVersion: 1, tasks: tasks.map(({ id, version }) => ({ id, version })),
      harnesses: harnesses.map(({ harness, model }) => ({ id: harness.id, version: versionByHarness.get(harness), model })),
      repetitions, ...versions, commandLine,
    }));
    await rename(pendingManifest, join(directory, 'manifest.json'));
  } finally {
    await rm(pendingManifest, { force: true });
  }

  const results: RunResult[] = [];
  for (const task of tasks) {
    for (const { harness, model } of harnesses) {
      for (let repetition = 1; repetition <= repetitions; repetition++) {
        const workspace = await mkdtemp(join(tmpdir(), 'token-autopsy-bench-'));
        try {
          const taskDirectory = resolve(task.directory);
          await cp(join(taskDirectory, 'workspace'), workspace, { recursive: true });
          const before = await snapshotWorkspace(workspace);
          const startedAt = new Date().toISOString();
          const attempt = await harness.run({ prompt: task.prompt, cwd: workspace, model, timeoutSeconds: task.timeoutSeconds });
          const diff = workspaceDiff(before, await snapshotWorkspace(workspace));
          const checked = await runner(process.execPath, ['check.mjs', workspace], { cwd: taskDirectory, timeoutSeconds: 30 });
          const check = checkResult(checked);
          const archive = join(directory, randomUUID());
          await mkdir(archive);
          await Promise.all([
            writeFile(join(archive, 'check.json'), jsonDocument({ ...checked, ...check })),
            writeFile(join(archive, 'harness.stdout.txt'), attempt.stdout),
            writeFile(join(archive, 'harness.stderr.txt'), attempt.stderr),
            writeFile(join(archive, 'workspace.diff'), diff),
          ]);

          await ingest({ store, ...logRoots });
          const { calls, sessionIds, complete } = await collectCalls(store, harness.id, attempt.sessionIds, archive);
          for (const call of calls) {
            if (attempt.sessionIds.includes(call.sessionId)) {
              call.projectPath ??= projectPath(workspace);
              call.harnessVersion ??= versionByHarness.get(harness) ?? null;
            }
          }
          const result: RunResult = {
            schemaVersion: 1, taskId: task.id, taskVersion: task.version, harness: harness.id,
            harnessVersion: versionByHarness.get(harness) ?? null, model, repetition, startedAt,
            durationMs: attempt.durationMs, timedOut: attempt.timedOut, exitCode: attempt.exitCode,
            ...check, sessionIds, callCount: calls.length, ...accountRun(calls, store, complete && !attempt.timedOut), ...versions,
          };
          await writeFile(join(archive, 'result.json'), jsonDocument(result));
          await appendFile(join(directory, 'results.jsonl'), `${JSON.stringify(result)}\n`);
          results.push(result);
        } finally {
          await rm(workspace, { recursive: true, force: true, maxRetries: 3 });
        }
      }
    }
  }
  return results;
}
