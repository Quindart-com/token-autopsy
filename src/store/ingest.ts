import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseClaudeCode } from '../adapters/harness/claude-code.ts';
import { parseCodex } from '../adapters/harness/codex.ts';
import { defaultCodexRoots, discoverClaudeCodeLogs, discoverCodexLogs } from '../adapters/harness/discover.ts';
import type { ParseResult } from '../adapters/harness/result.ts';
import type { HarnessId } from '../core/types.ts';
import type { SourceFile, Store } from './store.ts';

interface IngestOptions {
  store: Store;
  claudeRoot?: string;
  codexRoot?: string;
}

export interface IngestSummary {
  filesScanned: number;
  filesParsed: number;
  filesSkipped: number;
  callsAdded: number;
  warnings: string[];
  vanishedFiles: string[];
}

type ParseLog = (harness: HarnessId, file: string) => Promise<ParseResult>;

const parseLog: ParseLog = (harness, file) => harness === 'claude-code' ? parseClaudeCode(file) : parseCodex(file);

function sameFileVersion(current: SourceFile | null, next: SourceFile): boolean {
  return current?.harness === next.harness && current.size === next.size && current.mtimeMs === next.mtimeMs;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function fileVersion(harness: HarnessId, file: string): Promise<SourceFile | null> {
  try {
    const info = await stat(file);
    return info.isFile() ? { harness, file, size: info.size, mtimeMs: info.mtimeMs } : null;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

function underRoot(file: string, root: string): boolean {
  const path = relative(root, file);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export async function ingest(
  { store, claudeRoot, codexRoot }: IngestOptions,
  parse: ParseLog = parseLog,
): Promise<IngestSummary> {
  const roots = {
    'claude-code': resolve(claudeRoot ?? join(homedir(), '.claude', 'projects')),
    codex: codexRoot === undefined ? defaultCodexRoots().map((root) => resolve(root)) : [resolve(codexRoot)],
  };
  const [claudeFiles, codexFiles] = await Promise.all([
    discoverClaudeCodeLogs(roots['claude-code']), discoverCodexLogs(roots.codex),
  ]);
  const filesByHarness = { 'claude-code': claudeFiles, codex: codexFiles };
  const summary: IngestSummary = {
    filesScanned: claudeFiles.length + codexFiles.length,
    filesParsed: 0,
    filesSkipped: 0,
    callsAdded: 0,
    warnings: [],
    vanishedFiles: [],
  };
  const vanished = new Set<string>();

  for (const harness of ['claude-code', 'codex'] as const) {
    for (const file of filesByHarness[harness]) {
      const previous = store.getSource(file);
      try {
        const before = await fileVersion(harness, file);
        if (!before) {
          vanished.add(file);
          continue;
        }
        if (sameFileVersion(previous, before)) continue;

        const parsed = await parse(harness, file);
        const after = await fileVersion(harness, file);
        if (!after) {
          vanished.add(file);
          continue;
        }
        if (!sameFileVersion(before, after)) {
          summary.warnings.push(`${file}: changed during parsing. Will retry on the next ingest.`);
          continue;
        }
        const added = store.replaceSource(after, parsed, previous);
        if (added === null) {
          summary.warnings.push(`${file}: another ingest updated the stored source during parsing.`);
          continue;
        }
        summary.filesParsed++;
        summary.callsAdded += added;
        for (const warning of parsed.warnings) summary.warnings.push(`${file}: ${warning}`);
      } catch (error) {
        if (!isMissing(error)) throw error;
        vanished.add(file);
      }
    }
  }

  const discovered = new Set([...claudeFiles, ...codexFiles]);
  for (const { file, harness } of store.listSources()) {
    if (!discovered.has(file) && [roots[harness]].flat().some((root) => underRoot(file, root)) && !(await fileVersion(harness, file))) {
      vanished.add(file);
    }
  }
  summary.filesSkipped = summary.filesScanned - summary.filesParsed;
  summary.vanishedFiles = [...vanished].sort();
  return summary;
}
