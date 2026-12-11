import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { ParseResult } from './result.ts';

export function discoverClaudeCodeLogs(root = join(homedir(), '.claude', 'projects')): Promise<string[]> {
  return discover(root, (name) => name.endsWith('.jsonl'));
}

export function discoverCodexLogs(root = join(homedir(), '.codex', 'sessions')): Promise<string[]> {
  return discover(root, (name) => name.startsWith('rollout-') && name.endsWith('.jsonl'));
}

async function discover(root: string, matches: (name: string) => boolean): Promise<string[]> {
  const directories = [root];
  const files: string[] = [];
  for (const directory of directories) {
    try {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) directories.push(join(directory, entry.name));
        if (entry.isFile() && matches(entry.name)) files.push(join(directory, entry.name));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return files.sort();
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export async function* readLogRows(file: string, result: Pick<ParseResult, 'skippedLines'>) {
  const input = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let line = 0;
  try {
    for await (const text of lines) {
      line++;
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        result.skippedLines++;
        continue;
      }
      const row = asRecord(value);
      if (row) yield { row, line };
    }
  } finally {
    lines.close();
    input.destroy();
  }
}
