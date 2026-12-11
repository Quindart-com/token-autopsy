import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asRecord } from '../adapters/harness/discover.ts';

export const corpusDirectory = fileURLToPath(new URL('../../bench/corpus/', import.meta.url));

export interface BenchTask {
  id: string;
  version: number;
  prompt: string;
  timeoutSeconds: number;
  directory: string;
}

export async function loadCorpus(root = corpusDirectory): Promise<BenchTask[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const ids = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  return Promise.all(ids.map(async id => {
    const directory = join(root, id);
    const task = asRecord(JSON.parse(await readFile(join(directory, 'task.json'), 'utf8')));
    if (task?.id !== id || typeof task.version !== 'number' || !Number.isSafeInteger(task.version) || task.version < 1 ||
      typeof task.prompt !== 'string' || !task.prompt.trim() || typeof task.timeoutSeconds !== 'number' ||
      !Number.isSafeInteger(task.timeoutSeconds) || task.timeoutSeconds < 1 || task.checks !== 'check.mjs') {
      throw new Error(`Invalid benchmark task ${id}.`);
    }
    return { id, directory, version: task.version, prompt: task.prompt, timeoutSeconds: task.timeoutSeconds };
  }));
}
