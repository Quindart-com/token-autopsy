import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { asRecord } from '../adapters/harness/discover.ts';
import { versionNumber } from '../app/provenance.ts';
import type { HarnessId } from '../core/types.ts';

interface ProcessOptions {
  cwd: string;
  timeoutSeconds: number;
}

export interface ProcessResult {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export type ProcessRunner = (command: string, args: string[], options: ProcessOptions) => Promise<ProcessResult>;

export interface BenchHarness {
  id: HarnessId;
  version(): Promise<string | null>;
  run(options: ProcessOptions & { prompt: string; model: string | null }): Promise<ProcessResult & { sessionIds: string[] }>;
}

function resolveCommand(command: string, args: string[]): [string, string[]] {
  if (process.platform === 'win32' && (command === 'claude' || command === 'codex')) {
    // npm uses shell shims on Windows. Invoke their targets directly to preserve prompt arguments.
    for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
      const executable = join(dir, `${command}.exe`);
      if (existsSync(executable)) return [executable, args];
      if (!existsSync(join(dir, `${command}.cmd`))) continue;
      const modules = join(dir, 'node_modules');
      if (command === 'claude') {
        const native = join(modules, '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
        if (existsSync(native)) return [native, args];
      }
      const script = command === 'claude' ? join(modules, '@anthropic-ai', 'claude-code', 'cli.js')
        : join(modules, '@openai', 'codex', 'bin', 'codex.js');
      if (existsSync(script)) return [process.execPath, [script, ...args]];
    }
  }
  return [command, args];
}

export const runProcess: ProcessRunner = async (command, args, { cwd, timeoutSeconds }) => {
  const start = performance.now();
  const [file, argv] = resolveCommand(command, args);
  const windows = process.platform === 'win32';
  return new Promise(resolve => {
    const child = spawn(file, argv, { cwd, windowsHide: true, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', error => stderr.push(Buffer.from(`${error.message}\n`)));
    const deadline = setTimeout(() => {
      timedOut = true;
      if (child.pid === undefined) return;
      if (windows) {
        const kill = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
        kill.on('error', () => child.kill());
        kill.on('exit', code => { if (code !== 0) child.kill(); });
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL');
        }
      }
    }, timeoutSeconds * 1_000);
    child.once('close', exitCode => {
      clearTimeout(deadline);
      resolve({ exitCode, timedOut, durationMs: Math.round(performance.now() - start),
        stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
    });
  });
};

function json(text: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

export function createBenchHarness(id: HarnessId, runner: ProcessRunner = runProcess): BenchHarness {
  const command = id === 'claude-code' ? 'claude' : 'codex';
  return {
    id,
    async version() {
      const result = await runner(command, ['--version'], { cwd: process.cwd(), timeoutSeconds: 10 });
      return result.exitCode === 0 && !result.timedOut ? versionNumber(result.stdout) : null;
    },
    async run({ prompt, cwd, model, timeoutSeconds }) {
      if (id === 'claude-code') {
        const sessionId = randomUUID();
        const args = ['-p', '--output-format', 'json', '--permission-mode', 'acceptEdits', '--permission-prompts', 'none',
          '--session-id', sessionId, ...(model === null ? [] : ['--model', model]),
          '--allowedTools', 'Bash(node *)', 'PowerShell(node *)', '--', prompt];
        const result = await runner(command, args, { cwd, timeoutSeconds });
        const reported = json(result.stdout)?.session_id;
        // The requested ID also makes a log attributable if the process times out before printing its result.
        const actual = typeof reported === 'string' && reported.trim() ? reported : sessionId;
        return { ...result, sessionIds: [actual] };
      }

      const args = ['--ask-for-approval', 'never', 'exec', '--sandbox', 'workspace-write', '--skip-git-repo-check', '--json',
        ...(model === null ? [] : ['-m', model]), '--', prompt];
      const result = await runner(command, args, { cwd, timeoutSeconds });
      const sessionIds = new Set<string>();
      for (const line of result.stdout.split(/\r?\n/)) {
        const event = json(line);
        if (event?.type === 'thread.started' && typeof event.thread_id === 'string' && event.thread_id.trim()) {
          sessionIds.add(event.thread_id);
        }
      }
      return { ...result, sessionIds: [...sessionIds] };
    },
  };
}
