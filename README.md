# token-autopsy

A unit-economics instrument for AI agents. It answers one question: **what did this task cost, how much
of that was waste, and which harness does it cheaper without doing it worse?**

The unit of analysis is the task and its price. Every cost line cites a rule from a published,
versioned [waste taxonomy](docs/taxonomy.md). Numbers are never estimated: anything a harness does not
report is shown as `unknown`, never as zero.

## How it works

- **Task structure** is read (read-only) from the local T3 Code state database: threads, runs, tool
  calls, sub-agents and delegated child threads.
- **Per-call usage** comes from each harness's own session logs, exactly as the provider reported it.
  Supported harnesses: Claude Code and Codex CLI.
- Calls are de-duplicated, stored in a local SQLite file, priced against a versioned
  [price table](docs/pricing.md), and divided into ordinary spend and waste by the taxonomy rules.

Local-first: no services, no telemetry, no network calls except when you explicitly run an agent
(`calibrate`, `bench run`).

## Install

Requires Node.js 22.18 or later. No runtime dependencies.

```sh
npm install
npm run build
node dist/cli.js --help
```

## Use

```sh
token-autopsy tasks                      # recent tasks with their cost
token-autopsy report --task <threadId>   # full teardown; every line cites a rule id
token-autopsy waste  --task <threadId>   # waste only, largest first
token-autopsy calibrate --harness claude-code --cwd <project>   # measure the fixed prompt (spends money)
token-autopsy mcp                        # MCP server: the same teardown inside an agent host
```

Add `--json` to any command for machine-readable output. See the [CLI and MCP guide](docs/cli.md).

## Benchmarking and the index

```sh
token-autopsy bench validate
token-autopsy bench run --harness claude-code --harness codex --reps 3 --out <dir> --yes
token-autopsy bench summarize <dir>
token-autopsy index build <dir>... --out <snapshot.json>
```

A fixed [corpus](bench/corpus) of coding tasks, each with a published [rubric](docs/rubrics/README.md)
and an offline checker, is run unmodified across harnesses to report cost per success. See
[benchmarking](docs/benchmarking.md) and the [index methodology](docs/index-methodology.md).

## Documents

| Document | Contents |
|---|---|
| [docs/taxonomy.md](docs/taxonomy.md) | Waste taxonomy v0.1.0: rule ids, definitions, formulas |
| [docs/pricing.md](docs/pricing.md) | Price table, matching rules, API-equivalent pricing |
| [docs/schema.md](docs/schema.md) | Local store schema |
| [docs/cli.md](docs/cli.md) | Commands, MCP tools, JSON output contracts |
| [docs/benchmarking.md](docs/benchmarking.md) | Benchmark method and cost per success |
| [docs/index-methodology.md](docs/index-methodology.md) | How benchmark results become the index |

## License

Apache-2.0.
