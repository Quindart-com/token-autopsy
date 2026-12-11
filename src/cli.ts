#!/usr/bin/env node
import { calibrate } from './app/calibrate.ts';
import { count, label, money, renderReport, renderWaste, wasteReport } from './app/report.ts';
import { buildTaskAutopsy } from './app/task.ts';
import { AppTaskReader } from './app/task-reader.ts';
import { listTasks } from './app/tasks.ts';
import { corpusDirectory, loadCorpus } from './bench/corpus.ts';
import { createBenchHarness, runProcess } from './bench/harness.ts';
import { runBenchmark } from './bench/runner.ts';
import { renderSummary, summarizeDirectory } from './bench/summary.ts';
import type { HarnessId } from './core/types.ts';
import { buildIndex } from './index/build.ts';
import { readResultSet, readSnapshot, saveSnapshot } from './index/files.ts';
import { renderIndex } from './index/render.ts';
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
  bench run --harness <harness[:model]>... [--task <id>...] [--reps N] --out <dir> [--store <path>] --yes
  bench summarize <dir> [--json]
  bench validate
  index build <benchmark dir>... --out <snapshot.json> [--history <history.jsonl>]
  index show <snapshot.json> [--json]

Options available on Mode 1 commands:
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

async function bench(args: string[]): Promise<void> {
  const [action, ...options] = args;
  if (options.includes('--help') || options.includes('-h') || action === '--help' || action === '-h') {
    console.log(help);
    return;
  }
  if (action === 'validate' && options.length === 0) {
    const result = await runProcess(process.execPath, ['validate.mjs'], { cwd: corpusDirectory, timeoutSeconds: 90 });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    if (result.exitCode !== 0 || result.timedOut) throw new Error('Benchmark corpus validation failed.');
    return;
  }
  if (action === 'summarize') {
    const directories = options.filter(option => option !== '--json');
    const directory = directories[0];
    if (directories.length !== 1 || !directory || directory.startsWith('--') || options.length > 2) {
      throw new UsageError('Expected bench summarize <dir> [--json].');
    }
    const summary = await summarizeDirectory(directory);
    console.log(options.includes('--json') ? JSON.stringify(summary) : renderSummary(summary));
    return;
  }
  if (action !== 'run') throw new UsageError('Expected bench run, bench summarize, or bench validate.');

  const selections: { id: HarnessId; model: string | null }[] = [];
  const taskIds = new Set<string>();
  const singleton = new Map<string, string>();
  for (let index = 0; index < options.length; index++) {
    const option = options[index]!;
    if (!['--yes', '--harness', '--task', '--reps', '--out', '--store'].includes(option)) {
      throw new UsageError(`Unexpected argument ${option}.`);
    }
    if (singleton.has(option)) throw new UsageError(`Duplicate option ${option}.`);
    const value = option === '--yes' ? '' : options[++index];
    if (value === undefined || option !== '--yes' && (!value.trim() || value.startsWith('--'))) {
      throw new UsageError(`Expected a value after ${option}.`);
    }
    if (option === '--harness') {
      const colon = value.indexOf(':');
      const id = colon === -1 ? value : value.slice(0, colon);
      const model = colon === -1 ? null : value.slice(colon + 1);
      if (id !== 'claude-code' && id !== 'codex' || model !== null && !model.trim()) {
        throw new UsageError('Expected --harness claude-code[:model] or codex[:model].');
      }
      if (selections.some(selection => selection.id === id && selection.model === model)) {
        throw new UsageError(`Duplicate harness selection ${value}.`);
      }
      selections.push({ id, model });
    } else if (option === '--task') taskIds.add(value);
    else singleton.set(option, value);
  }
  const outDir = singleton.get('--out');
  if (!outDir || selections.length === 0) throw new UsageError('Expected --out <dir> and at least one --harness.');
  const reps = singleton.get('--reps') ?? '1';
  const repetitions = Number(reps);
  if (!/^\d+$/.test(reps) || !Number.isSafeInteger(repetitions) || repetitions < 1) {
    throw new UsageError('Expected --reps to be a positive integer.');
  }
  console.error('Benchmarking runs real agents and spends money.');
  if (!singleton.has('--yes')) throw new UsageError('Pass --yes to run the benchmark.');

  const corpus = await loadCorpus();
  const tasks = taskIds.size === 0 ? corpus : [...taskIds].map(id => {
    const task = corpus.find(entry => entry.id === id);
    if (task === undefined) throw new UsageError(`Unknown benchmark task ${id}.`);
    return task;
  });
  const implementations = new Map<HarnessId, ReturnType<typeof createBenchHarness>>();
  const harnesses = selections.map(({ id, model }) => {
    const harness = implementations.get(id) ?? createBenchHarness(id);
    implementations.set(id, harness);
    return { harness, model };
  });
  const store = openStore(singleton.get('--store'));
  try {
    const results = await runBenchmark({ tasks, harnesses, repetitions, outDir, store, commandLine: ['token-autopsy', 'bench', ...args] });
    console.log(`Archived ${count(results.length)} benchmark attempts in ${label(outDir)}.`);
  } finally {
    store.close();
  }
}

async function indexCommand(args: string[]): Promise<void> {
  const [action, ...options] = args;
  if (args.includes('--help') || args.includes('-h')) {
    console.log(help);
    return;
  }
  if (action === 'show') {
    const paths = options.filter(option => option !== '--json');
    const path = paths[0];
    if (paths.length !== 1 || !path?.trim() || path.startsWith('--') || options.length > 2) {
      throw new UsageError('Expected index show <snapshot.json> [--json].');
    }
    console.log(renderIndex(await readSnapshot(path), options.includes('--json')));
    return;
  }
  if (action !== 'build') throw new UsageError('Expected index build or index show.');

  const directories: string[] = [];
  const paths = new Map<string, string>();
  for (let index = 0; index < options.length; index++) {
    const option = options[index]!;
    if (option === '--out' || option === '--history') {
      if (paths.has(option)) throw new UsageError(`Duplicate option ${option}.`);
      const value = options[++index];
      if (!value?.trim() || value.startsWith('--')) throw new UsageError(`Expected a value after ${option}.`);
      paths.set(option, value);
    } else if (option.trim() && !option.startsWith('--')) directories.push(option);
    else throw new UsageError(`Unexpected argument ${option}.`);
  }
  const out = paths.get('--out');
  if (!out || directories.length === 0) throw new UsageError('Expected at least one benchmark directory and --out <snapshot.json>.');
  const snapshot = buildIndex(await Promise.all(directories.map(readResultSet)));
  await saveSnapshot(snapshot, out, paths.get('--history'));
  console.log(renderIndex(snapshot));
}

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
  if (args[0] === 'bench') {
    await bench(args.slice(1));
    return;
  }
  if (args[0] === 'index') {
    await indexCommand(args.slice(1));
    return;
  }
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
