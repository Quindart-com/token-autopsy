import { link, mkdtemp, open, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { asRecord } from '../adapters/harness/discover.ts';
import { methodologyVersion, type IndexResultSet, type IndexSnapshot } from './build.ts';

const nonempty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const harness = (value: unknown) => value === 'claude-code' || value === 'codex';
const model = (value: unknown) => value === null || typeof value === 'string';
const taskVersion = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const nonnegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const wasteRules = ['W-SPAWN', 'W-TOOLFAIL', 'W-RESEND', 'W-SYSPROMPT'];

function validManifest(value: unknown): value is IndexResultSet['manifest'] {
  const manifest = asRecord(value);
  if (manifest?.schemaVersion !== 1 || !Array.isArray(manifest.tasks) || manifest.tasks.length === 0 ||
    !Array.isArray(manifest.harnesses) || manifest.harnesses.length === 0) return false;
  const ids = new Set<string>();
  for (const task of manifest.tasks) {
    const row = asRecord(task);
    if (typeof row?.id !== 'string' || !nonempty(row.id) || !taskVersion(row.version) || ids.has(row.id)) return false;
    ids.add(row.id);
  }
  return manifest.harnesses.every(value => {
    const row = asRecord(value);
    return harness(row?.id) && model(row?.model);
  });
}

function validAttempt(value: unknown): value is IndexResultSet['results'][number] {
  const run = asRecord(value);
  if (run?.schemaVersion !== 1 || !nonempty(run.taskId) || !taskVersion(run.taskVersion) ||
    !harness(run.harness) || !model(run.model) || run.harnessVersion !== null && !nonempty(run.harnessVersion) ||
    !taskVersion(run.repetition) || typeof run.startedAt !== 'string' || !Number.isFinite(Date.parse(run.startedAt)) ||
    !nonnegative(run.durationMs) || typeof run.pass !== 'boolean' ||
    run.checkerError !== null && typeof run.checkerError !== 'string' || run.cost !== null && !nonnegative(run.cost) ||
    !nonnegative(run.knownCost) || !Array.isArray(run.sessionIds) || !run.sessionIds.every(nonempty) ||
    run.runId !== undefined && !nonempty(run.runId) ||
    !nonempty(run.taxonomyVersion) || !nonempty(run.priceTableVersion) || !nonempty(run.toolVersion)) return false;
  const waste = asRecord(run.waste);
  return waste !== null && wasteRules.every(rule => Object.hasOwn(waste, rule)) &&
    Object.entries(waste).filter(([rule]) => rule.startsWith('W-')).every(([, value]) => {
      const tally = asRecord(value);
      const cost = asRecord(tally?.cost);
      return nonnegative(tally?.knownCost) && (cost?.total === null || nonnegative(cost?.total));
    });
}

export async function readResultSet(dir: string): Promise<IndexResultSet> {
  const manifestPath = join(dir, 'manifest.json');
  const resultsPath = join(dir, 'results.jsonl');
  const [manifestText, resultsText] = await Promise.all([readFile(manifestPath, 'utf8'), readFile(resultsPath, 'utf8')]);
  let manifest: IndexResultSet['manifest'];
  try {
    const value: unknown = JSON.parse(manifestText);
    if (!validManifest(value)) throw new Error('Invalid benchmark manifest.');
    manifest = value;
  } catch (error) {
    throw new Error(`Invalid benchmark manifest in ${manifestPath}.`, { cause: error });
  }
  const results: IndexResultSet['results'][number][] = [];
  for (const [index, line] of resultsText.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      const result: unknown = JSON.parse(line);
      if (!validAttempt(result)) throw new Error('Invalid benchmark result.');
      results.push(result);
    } catch (error) {
      throw new Error(`Invalid benchmark result in ${resultsPath} on line ${index + 1}.`, { cause: error });
    }
  }
  return { dir, manifest, results };
}

export async function readSnapshot(path: string): Promise<IndexSnapshot> {
  const contents = await readFile(path, 'utf8');
  try {
    const snapshot = asRecord(JSON.parse(contents));
    if (snapshot?.methodologyVersion !== methodologyVersion || !Array.isArray(snapshot.groups)) {
      throw new Error('Invalid index snapshot.');
    }
    return snapshot as unknown as IndexSnapshot;
  } catch (error) {
    throw new Error(`Invalid or unsupported index snapshot in ${path}.`, { cause: error });
  }
}

export async function saveSnapshot(snapshot: IndexSnapshot, out: string, history?: string): Promise<void> {
  const target = resolve(out);
  if (history !== undefined && resolve(history) === target) throw new Error('Choose different snapshot and history files.');
  const stage = await mkdtemp(join(dirname(target), '.index-'));
  try {
    const pending = join(stage, 'snapshot.json');
    await writeFile(pending, `${JSON.stringify(snapshot, null, 2)}\n`);
    try {
      // Publish the complete file atomically. A hard link fails if the target already exists.
      await link(pending, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Snapshot already exists at ${out}.`);
      throw error;
    }
    if (history !== undefined) {
      try {
        const snapshotInfo = await stat(pending, { bigint: true });
        const file = await open(history, 'a+');
        try {
          const historyInfo = await file.stat({ bigint: true });
          if (historyInfo.dev === snapshotInfo.dev && historyInfo.ino === snapshotInfo.ino) {
            throw new Error('Choose different snapshot and history files.');
          }
          const lastByte = Buffer.alloc(1);
          const { bytesRead } = historyInfo.size === 0n ? { bytesRead: 0 }
            : await file.read(lastByte, 0, 1, historyInfo.size - 1n);
          const separator = bytesRead > 0 && lastByte[0] !== 10 ? '\n' : '';
          await file.appendFile(`${separator}${JSON.stringify(snapshot)}\n`);
        } finally {
          await file.close();
        }
      } catch (error) {
        await unlink(target);
        throw error;
      }
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
