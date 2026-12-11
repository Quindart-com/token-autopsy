# CLI and MCP

Run `npm run build`, then use `node dist/cli.js --help` or the installed `token-autopsy` command. The CLI exits with 0 on success, 1 on a runtime error, and 2 on a usage error. Run scope includes delegated child threads by default. Native harness descendants are included even when `--no-children` excludes delegated T3 threads.

Costs use the versioned API rate table. Readable output uses `unknown` for missing amounts. JSON uses `null` and represents money in USD and shares as fractions from 0 to 1. Known cost is the sum of priced token classes. Total task cost is available when all selected sessions have usage, all calls can be priced, and coverage has no gaps.

## JSON output

Each invocation of a command with `--json` produces one JSON object on stdout.

| Command | Top-level fields |
| --- | --- |
| `ingest` | `filesScanned`, `filesParsed`, `filesSkipped`, `callsAdded`, `warnings`, `vanishedFiles` |
| `tasks` | `tasks` array of `id`, `title`, `createdAt`, `totalCost`, `knownCost`, `callCount`, `harnesses` |
| `report` | `task`, `runs`, `children`, `autopsy`, `coverage` |
| `waste` | `task`, `taxonomyVersion`, `priceTableVersion`, `rules`, `lines`, `totals`, `coverage` |
| `calibrate` | `harness`, `harnessVersion`, `model`, `projectPath`, `prefixTokens`, `measuredAt`, `source`, `sessionId` |
| `bench summarize` | `tasks` and `overall` comparison groups |
| `index show` | `methodologyVersion`, version lists, `attemptDateRange`, and `groups` |

`tasks` defaults to 20 results, newest first. Its `--since` filter accepts an ISO date or a timestamp with a timezone and includes results at the boundary. `ingest`, `tasks`, `report`, and `waste` refresh the store incrementally. `report --no-ingest` uses the existing store.

### Report

- `task` has `id`, `title`, `projectPath`, and `createdAt`. `children` lists the IDs of all visited child threads.
- Each entry in `runs` has `id`, `threadId`, `ordinal`, `harness`, `driver`, `model`, `sessions`, and `callCount`. A session reference has `harness` and `sessionId`. When several runs share a session, a call is assigned to the one run whose reported time interval contains it. Calls without a unique match remain part of the task.
- `autopsy` has `taxonomyVersion`, `priceTableVersion`, `totalCost`, `calls`, `lines`, `totals`, and `notes`. Each call has `harness`, `model`, `callKey`, `sessionId`, `timestamp`, and nullable `runId`. Each cost line has `harness`, `ruleId`, `bound`, `callKey`, `sessionId`, `tokens`, `cost`, and optional rule `params`.
- `tokens` and `cost` break down `inputUncached`, `cacheRead`, `cacheWrite5m`, `cacheWrite1h`, `cacheWriteUntyped`, and `output`. `cost` also has `total`. In the engine's per-class data, a null class remains null even when other reported counters are sufficient to price the whole call. `totals` has `overall` and `byRule`, each tally containing these breakdowns plus `knownCost` and `unknownLineCount`.
- `coverage` has `runsWithoutSessions` (`threadId`, `runId`, `ordinal`), `sessionsWithoutCalls` (session references), `unpricedCalls` (`reason`, `model`, `callCount`), `missingThreads` (child IDs), and `unlinkedUnassignedItems` (`threadId`, `itemId`).

For app integrations, construct an `AppTaskReader` to expose the provider sessions of T3 items recorded without a run. A reader that only exposes task and lineage records leaves those items visible as coverage gaps.

### Waste

`rules` contains `ruleId`, `definition`, `bound`, `tokens` (the combined count), `cost`, `knownCost`, and `share` of total task cost. `lines` uses the report's cost-line structure and only contains waste rules. Both lists sort by known cost descending. `totals` contains `cost` (complete waste attribution when available), `knownCost`, `taskCost`, and `shareOfTotalCost` (known waste divided by total task cost, or null when the denominator is missing or zero).

Calibration starts one new non-interactive session and can incur charges. The command writes its notice to stderr. It measures only the first reported call. The log must report all three counts needed for its context size. A report matches calibrations using the logged harness version, the reported model, and the working directory from the log when available. The task's T3 project path supplies the directory when the log omits it.

## Benchmarks

```text
token-autopsy bench run --harness claude-code[:model] --harness codex[:model] [--task id ...] [--reps N] --out <dir> [--store path] --yes
token-autopsy bench summarize <dir> [--json]
token-autopsy bench validate
```

Repeat `--harness` to compare configurations and `--task` to select corpus tasks. The defaults are all six tasks and one repetition per configuration. `bench run` prints a spending notice and requires `--yes` before opening the store or starting the harnesses. Choose an output directory for the archives. `bench summarize` reads its `results.jsonl` and `bench validate` checks each starter and reference solution locally. See [benchmarking methodology](benchmarking.md) for grading, archives, and how unknown costs affect the comparison.

## Index

```text
token-autopsy index build <benchmark dir>... --out <snapshot.json> [--history <history.jsonl>]
token-autopsy index show <snapshot.json> [--json]
```

`index build` reads each directory's `manifest.json` and `results.jsonl`, writes a new snapshot,
and prints the comparison table. It refuses to replace an existing snapshot. `--history` appends
the complete snapshot as one JSON line. `index show` reads the saved snapshot and prints the same
table or a JSON object.

The manifest defines the declared corpus. When an archive contains older task versions or tasks
outside its current manifest, the index uses each configuration's observed task-version combinations
for those historical comparisons, as in `bench summarize`. Attempt versions come from the result
records because the manifest describes the latest invocation. Duplicate attempts are matched by run
ID when present, by the benchmark session ID in current archives, or by their recorded facts when
the attempt has no session.

Each comparison records its task versions and separates full-coverage rankings, partial coverage,
and unranked entries. The JSON includes each configuration's per-task attempt counts, success rate,
cost per success, waste share, and median wall time. An incomplete entry shows the sum of known
attempt costs as a lower bound. A comparison with mixed taxonomy or price table versions has no
rankings. The index cost uses floating-point logarithms for the geometric mean and rounds the result
to 0.00000001 USD. See the [index methodology](index-methodology.md) for the eligibility and ranking rules.

## MCP over stdio

Start the server with `node dist/cli.js mcp`. It exchanges newline-delimited JSON-RPC 2.0 messages and negotiates protocol `2025-06-18`. Its tools are:

- `list_tasks {limit?}` returns the CLI tasks JSON as text and structured content.
- `task_report {threadId, includeChildren?, format?}` defaults to Markdown. Use `json` for the CLI report JSON as text and structured content, or `html` for one self-contained document.
- `task_waste {threadId}` returns the readable CLI waste report as text.
