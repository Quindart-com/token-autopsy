# AGENTS.md — token-autopsy (PUBLIC)

Read this before touching anything in this repository.

## What this is
Token Autopsy is a unit-economics instrument for AI agents. It answers one question:
*what did this task cost, how much of that was waste, and which harness does it cheaper without doing it worse?*

The unit of analysis is the **task and its price**. It is NOT an observability tool.
Do not use trace/span terminology. Do not build a general debugging dashboard.

## Two-repository system
- **This repo (`Quindart-com/token-autopsy`) is PUBLIC, Apache-2.0.** It holds the non-defensible
  implementation: CLI, core library, local SQLite store, source adapters, waste engine, benchmark
  runner, `docs/taxonomy.md`, `docs/rubrics/`, tests, CI, examples.
- **`Quindart-com/token-autopsy-index` is PRIVATE.** It holds accumulated data, index numbers,
  benchmark archives and internal drafts.
- **Dependency rule:** the private repo depends on this one. This repo must build, test and run
  with no reference to the private repo — no imports, submodules, paths, URLs or data from it.
  If you find yourself needing something from it, stop and report a design error.

## Architecture
- **Task structure** comes from the T3 Code local state database, opened strictly read-only:
  threads, runs, turns, tool calls, sub-agents, errors, compactions. Its schema is private to T3,
  so the adapter checks the schema version and refuses to run on a mismatch rather than guess.
- **Per-call usage** comes from each harness's own session logs (exact provider-reported numbers):
  Claude Code (`~/.claude/projects/**/*.jsonl`) and Codex (`~/.codex/sessions/**/rollout-*.jsonl`).
  T3's per-turn `tokenUsage` is a context-window snapshot, not billed usage: never price from it.
- Joining the two is by harness session id. A turn with no matched usage is `unknown`.
- Output: CLI (`report`, `waste`; human-readable by default, `--json`) plus an MCP server so the
  teardown can be shown inside T3. Separate tool; no changes to T3 itself.
- Runtime: TypeScript on Node 22+, **zero runtime dependencies** (`node:sqlite` built in).
  Dev dependencies need a one-sentence justification.
- No network calls except when the user explicitly runs an agent (`calibrate`, `bench run`).

## This repo MUST NOT contain
Accumulated datasets, index numbers, benchmark result archives, internal notes, secrets,
API keys, or raw user data. Tests use synthetic fixtures only.

## Working rules
- Work proceeds in milestones (M1 instrument, M2 benchmarking, M3 index). A milestone starts only
  after the owner writes "approved" for the previous one. M2 and M3 are gated.
- Correctness over coverage. **Never estimate.** Usage that is not reported is recorded as
  `unknown`, never as zero.
- Every cost line in output cites a taxonomy rule id. Rules are versioned in `docs/taxonomy.md`.
- Local-first. No hosted services, telemetry, analytics, auth or cloud dependencies.
- Ask before: adding a harness, changing the schema, adding a dependency, expanding scope.
- If you spot a design flaw in an approved milestone, write it down and ask; do not silently fix.
- Commit messages describe what was done in plain language ("Add SQLite store schema"); no milestone prefixes.
- **Authorship:** the owner is the sole author. No `Co-Authored-By` or other attribution trailers,
  and no mention of the tools or assistants used to build this, in commits, PRs, code, or docs.
