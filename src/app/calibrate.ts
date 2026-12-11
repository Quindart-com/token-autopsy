import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { asRecord } from '../adapters/harness/discover.ts';
import type { HarnessId } from '../core/types.ts';
import { ingest } from '../store/ingest.ts';
import type { Store, StoredCalibration } from '../store/store.ts';
import { projectPath, versionNumber } from './provenance.ts';
import type { LogRoots } from './task.ts';

export type ProcessRunner = (command: 'claude' | 'codex', args: string[], cwd: string) => Promise<{ stdout: string }>;

const exec = promisify(execFile);
const runProcess: ProcessRunner = async (command, args, cwd) => {
  if (process.platform === 'win32') {
    // npm installs command shims on Windows. Invoke the corresponding executable or Node entry point directly.
    for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
      const executable = join(dir, `${command}.exe`);
      if (existsSync(executable)) return exec(executable, args, { cwd, windowsHide: true });
      if (!existsSync(join(dir, `${command}.cmd`))) continue;
      if (command === 'claude') {
        const native = join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
        if (existsSync(native)) return exec(native, args, { cwd, windowsHide: true });
      }
      const script = command === 'claude'
        ? join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
        : join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (existsSync(script)) return exec(process.execPath, [script, ...args], { cwd, windowsHide: true });
    }
  }
  return exec(command, args, { cwd, windowsHide: true });
};

function codexSessionId(stdout: string): string | null {
  const sessions = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    const event = asRecord(value);
    if (event?.type === 'thread.started' && typeof event.thread_id === 'string' && event.thread_id.trim()) {
      sessions.add(event.thread_id);
    }
  }
  return sessions.size === 1 ? sessions.values().next().value ?? null : null;
}

interface CalibrationOptions extends LogRoots {
  harness: HarnessId;
  cwd: string;
  model?: string;
  store: Store;
  runner?: ProcessRunner;
  notice?: (message: string) => void;
}

export async function calibrate({
  harness, cwd, model, store, runner = runProcess, notice = console.error, ...roots
}: CalibrationOptions): Promise<StoredCalibration> {
  const directory = resolve(cwd);
  const command = harness === 'claude-code' ? 'claude' : 'codex';
  const harnessVersion = versionNumber((await runner(command, ['--version'], directory)).stdout);
  if (harnessVersion === null) throw new Error(`Could not read the ${harness} version.`);
  const existing = new Set(store.listSessions().filter(session => session.harness === harness).map(session => session.sessionId));
  const claudeId = randomUUID();
  const args = harness === 'claude-code'
    ? ['-p', 'ok', '--session-id', claudeId, ...(model === undefined ? [] : ['--model', model])]
    : ['exec', '--json', '--skip-git-repo-check', ...(model === undefined ? [] : ['-m', model]), 'ok'];
  notice(`Calibration runs ${harness} with a one-word prompt and can incur charges.`);
  const { stdout } = await runner(command, args, directory);
  const sessionId = harness === 'claude-code' ? claudeId : codexSessionId(stdout);
  if (sessionId === null) throw new Error('Could not identify the new Codex session from its JSON output.');
  if (existing.has(sessionId)) throw new Error(`Calibration session ${sessionId} already existed in the store.`);

  await ingest({ store, ...roots });
  const first = store.readCalls({ harness, sessionId })[0];
  if (first === undefined) throw new Error(`No model calls were ingested for calibration session ${sessionId}. Check the log root.`);
  const { inputUncached, cacheRead, cacheWrite } = first.usage;
  if (inputUncached === null || cacheRead === null || cacheWrite === null) {
    const unknown = Object.entries({ inputUncached, cacheRead, cacheWrite })
      .filter(([, value]) => value === null).map(([field]) => field);
    throw new Error(`Cannot record calibration. The first call has unknown context counts for ${unknown.join(', ')}.`);
  }
  const prefixTokens = inputUncached + cacheRead + cacheWrite;
  if (!Number.isSafeInteger(prefixTokens)) throw new Error('Calibration prefix is outside the safe token-count range.');
  if (!first.model) throw new Error('Cannot record calibration. The first call did not report its model.');
  const record = {
    harness, harnessVersion, model: first.model, projectPath: projectPath(directory),
    prefixTokens, measuredAt: new Date().toISOString(), source: `${first.source.file}:${first.source.line}`, sessionId,
  };
  store.insertCalibration(record);
  return record;
}
