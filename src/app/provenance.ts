import { isAbsolute, normalize, resolve } from 'node:path';
import { asRecord, readLogRows } from '../adapters/harness/discover.ts';
import type { HarnessId } from '../core/types.ts';

export function versionNumber(value: unknown): string | null {
  return typeof value === 'string'
    ? /\b\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?\b/.exec(value)?.[0] ?? null
    : null;
}

export function projectPath(path: string): string {
  const absolute = normalize(resolve(path));
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
}

export interface Provenance {
  harnessVersion: string | null;
  projectPath: string | null;
}

function logPath(value: unknown): string | null {
  return typeof value === 'string' && isAbsolute(value) ? projectPath(value) : null;
}

/** Only reads stored call lines for Claude Code, and session metadata for Codex. */
export async function readProvenance(harness: HarnessId, file: string, lines: Set<number>): Promise<Map<number, Provenance>> {
  const result = new Map<number, Provenance>();
  try {
    for await (const { row, line } of readLogRows(file, { skippedLines: 0 })) {
      if (harness === 'codex') {
        if (row.type !== 'session_meta') continue;
        const payload = asRecord(row.payload);
        const provenance = { harnessVersion: versionNumber(payload?.cli_version), projectPath: logPath(payload?.cwd) };
        for (const callLine of lines) result.set(callLine, provenance);
        break;
      }
      if (!lines.has(line)) continue;
      result.set(line, { harnessVersion: versionNumber(row.version), projectPath: logPath(row.cwd) });
      if (result.size === lines.size) break;
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT' && code !== 'ENOTDIR' && code !== 'EACCES' && code !== 'EPERM') throw error;
  }
  return result;
}
