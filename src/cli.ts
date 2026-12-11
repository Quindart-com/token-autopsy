#!/usr/bin/env node
import { calibrate } from './app/calibrate.ts';
import { count, label, money, renderReport, renderWaste, wasteReport } from './app/report.ts';
import { buildTaskAutopsy } from './app/task.ts';
import { AppTaskReader } from './app/task-reader.ts';
import { listTasks } from './app/tasks.ts';
import { serveMcp } from './mcp/server.ts';
import { ingest } from './store/ingest.ts';
import { openStore } from './store/store.ts';

const help = `Usage: token-autopsy <command> [options]

  ingest
  tasks [--limit N] [--since ISO]
  report --task <threadId> [--no-children] [--no-ingest]
  waste --task <threadId>
  calibrate --harness claude-code|codex --cwd <dir> [--model <id>]
  mcp

Options available on every command:
  --store <path>       Override the local SQLite store
  --t3-db <path>       Override the read-only T3 database
  --claude-root <dir>  Override the Claude Code projects log root
  --codex-root <dir>   Override the Codex sessions log root
  --json              Output JSON (mcp always uses JSON-RPC)
  --help, -h          Show this help`;

const commandOptions = {
  ingest: [],
  tasks: ['--limit', '--since'],
  report: ['--task', '--no-children', '--no-ingest'],
  waste: ['--task'],
  calibrate: ['--harness', '--cwd', '--model'],
  mcp: [],
} as const;
type Command = keyof typeof commandOptions;
const values = ['--store', '--t3-db', '--claude-root', '--codex-root', '--limit', '--since', '--task', '--harness', '--cwd', '--model'];
const flags = ['--json', '--no-children', '--no-ingest', '--help', '-h'];
const globals = ['--store', '--t3-db', '--claude-root', '--codex-root', '--json'];

class UsageError extends Error {}

function parse(args: string[]) {
  let command: Command | undefined;
  const options = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (values.includes(arg) || flags.includes(arg)) {
      if (options.has(arg)) throw new UsageError(`Duplicate option ${arg}.`);
      const hasValue = values.includes(arg);
      const value = hasValue ? args[++index] : '';
      if (value === undefined || hasValue && (!value.trim() || value.startsWith('--') || value === '-h')) {
        throw new UsageError(`Expected a value after ${arg}.`);
      }
      options.set(arg, value);
    } else if (!command && Object.hasOwn(commandOptions, arg)) {
      command = arg as Command;
    } else {
      throw new UsageError(`Unexpected argument ${arg}.`);
    }
  }
  if (options.has('--help') || options.has('-h')) return null;
  if (!command) throw new UsageError('Expected a command. Run token-autopsy --help for usage.');
  const allowed = [...globals, ...commandOptions[command]];
  for (const option of options.keys()) {
    if (!allowed.includes(option)) throw new UsageError(`Option ${option} is unavailable for ${command}.`);
  }
  const task = options.get('--task');
  if ((command === 'report' || command === 'waste') && !task) throw new UsageError('Expected --task <threadId>.');
  const harness = options.get('--harness');
  const cwd = options.get('--cwd');
  if (command === 'calibrate' && (harness !== 'claude-code' && harness !== 'codex' || !cwd)) {
    throw new UsageError('Expected --harness claude-code|codex and --cwd <dir>.');
  }
  const limitArg = options.get('--limit');
  const limit = limitArg === undefined ? undefined : Number(limitArg);
  if (limitArg !== undefined && (!/^\d+$/.test(limitArg) || !Number.isSafeInteger(limit))) {
    throw new UsageError('Expected --limit to be a non-negative integer.');
  }
  const since = options.get('--since');
  if (since !== undefined && (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/i.test(since) ||
    !Number.isFinite(Date.parse(since)) || new Date(since.slice(0, 10)).toISOString().slice(0, 10) !== since.slice(0, 10))) {
    throw new UsageError('Expected --since to be an ISO date or timestamp with a timezone.');
  }
  return { command, options, task, harness, cwd, limit, since };
}

async function main(args: string[]): Promise<void> {
  const parsed = parse(args);
  if (parsed === null) {
    console.log(help);
    return;
  }
  const { command, options, task, harness, cwd, limit, since } = parsed;
  const claudeRoot = options.get('--claude-root');
  const codexRoot = options.get('--codex-root');
  const t3Path = options.get('--t3-db');
  const roots = { ...(claudeRoot === undefined ? {} : { claudeRoot }), ...(codexRoot === undefined ? {} : { codexRoot }) };
  const store = openStore(options.get('--store'));
  const print = (value: object, human: () => string) => console.log(options.has('--json') ? JSON.stringify(value) : human());
  try {
    if (command === 'mcp') {
      await serveMcp({ store, ...roots, ...(t3Path === undefined ? {} : { t3Path }) });
      return;
    }
    if (command === 'ingest') {
      const summary = await ingest({ store, ...roots });
      print(summary, () => [
        `Scanned ${count(summary.filesScanned)} files · parsed ${count(summary.filesParsed)} · skipped ${count(summary.filesSkipped)}`,
        `Added ${count(summary.callsAdded)} canonical calls`,
        ...summary.warnings.map(warning => `Warning: ${label(warning)}`),
        ...summary.vanishedFiles.map(file => `Missing file: ${label(file)}`),
      ].join('\n'));
      return;
    }
    if (command === 'calibrate') {
      const model = options.get('--model');
      const result = await calibrate({
        store, ...roots, cwd: cwd!, harness: harness as 'claude-code' | 'codex',
        ...(model === undefined ? {} : { model }),
      });
      print(result, () => `${result.harness} ${result.harnessVersion} / ${label(result.model)}: ${count(result.prefixTokens)} prefix tokens · ${label(result.source)}`);
      return;
    }

    const t3 = new AppTaskReader(t3Path);
    try {
      if (command === 'tasks') {
        const result = await listTasks({
          store, t3, ...roots,
          ...(limit === undefined ? {} : { limit }), ...(since === undefined ? {} : { since }),
        });
        print(result, () => result.tasks.length === 0 ? 'No tasks found.' : result.tasks.map(row =>
          `${label(row.createdAt)}  ${money(row.totalCost)}  ${count(row.callCount)} calls  ${row.harnesses.join(', ') || 'unknown'}  ${label(row.title)} [${label(row.id)}]`
        ).join('\n'));
      } else {
        const report = await buildTaskAutopsy({
          threadId: task!, store, t3, ...roots,
          includeChildren: !options.has('--no-children'), ingestFirst: !options.has('--no-ingest'),
        });
        if (command === 'report') print(report, () => renderReport(report));
        else {
          const waste = wasteReport(report);
          print(waste, () => renderWaste(waste));
        }
      }
    } finally {
      t3.close();
    }
  } finally {
    store.close();
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(`token-autopsy: ${label(error instanceof Error ? error.message : String(error))}`);
  process.exitCode = error instanceof UsageError ? 2 : 1;
}
