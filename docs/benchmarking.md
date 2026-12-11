# Benchmarking

Mode 2 runs each selected corpus task against each selected harness and model configuration. An attempt starts with a fresh temporary copy of the task's `workspace/` and the exact prompt and timeout from `task.json`. A repetition is another independent attempt with the same inputs. `token-autopsy bench validate` verifies that each starter fails its checks and each reference solution passes. See the [task rubrics](rubrics/README.md).

## Execution and grading

Each harness starts a new session with the temporary workspace as its working directory. The benchmark keeps the checker, grading helpers, and reference solution in the corpus directory. Claude Code uses its edit permission mode and preapproves commands starting with `node` in Bash or PowerShell. Those commands run with the host account's filesystem access. Codex CLI runs with the `workspace-write` sandbox and approvals disabled. Installed CLI versions, local configuration, operating system, provider behavior, and model versions can influence outcomes. Model output is nondeterministic. Use repetitions to measure variation and specify explicit model IDs when a configuration must stay stable.

The harness commands are below. Omit the model flag and its value to use the installed harness's default. Each placeholder is passed as one argument.

```text
claude -p --output-format json --permission-mode acceptEdits --permission-prompts none --session-id <uuid> [--model <model>] --allowedTools "Bash(node *)" "PowerShell(node *)" -- <prompt>
codex --ask-for-approval never exec --sandbox workspace-write --skip-git-repo-check --json [-m <model>] -- <prompt>
```

Claude Code print mode returns a JSON result with `session_id`. The runner supplies a fresh UUID so the session can still be attributed if it stops before returning a result. Codex CLI writes JSON lines. The `thread.started` event supplies `thread_id`. The non-Git workspace uses `--skip-git-repo-check`.

After the harness exits or reaches its deadline, the runner invokes `node check.mjs <workspace>` in the task's corpus directory. The checker reports a pass only when every criterion passes. Exit `1` means a graded failure. Exit `2`, malformed or inconsistent output, and a checker timeout are recorded as checker errors and count as failed attempts. A harness that exits unsuccessfully or reaches its deadline can still leave a workspace that passes the checker. The result records the harness exit code and timeout independently of the grade. Wall time covers the harness invocation through process exit, including timeout termination when applicable.

## Accounting and comparison

Token Autopsy ingests native session logs into the local store and attributes each attempt to its session IDs and linked descendant sessions. It prices reported calls at the [same API-equivalent rates as Mode 1](pricing.md) and applies the [same waste taxonomy](taxonomy.md). Per-rule totals are keyed by taxonomy rule ID. The requested model labels the configuration. Each call's logged model determines the rate used. Stored calibrations apply when their harness version, logged model, and project path match. Fresh workspaces typically lack a matching calibration, so `W-SYSPROMPT` often has unknown cost.

Missing sessions prevent a complete attempt total. A forced timeout can leave usage unreported, so the runner preserves known cost and reports the attempt total as unknown. Missing token counts, unsupported tiers, unsplit positive cache writes, and absent model rates can also leave costs unknown. The current rate table contains Anthropic model rates, so Codex CLI calls with positive usage can supply token counts but have unknown cost. These prices measure equivalent API usage. Subscription invoices follow the provider's plan.

`costPerSuccess` divides the total cost of all attempts, including failures, by the number of checker passes. It is unknown if any attempt cost is unknown or there are zero passes. `knownCostPerSuccess` divides the priced portion of all attempts by the same pass count and is flagged as partial when any total is unknown. Median attempt cost requires prices for every attempt. Waste share divides the known cost of the `W-*` rules by the complete cost of the attempts and is flagged as partial when some waste costs are unknown. A zero or unknown denominator yields an unknown waste share.

The task version changes when the prompt, starting workspace, or checks change. Per-task results group by task ID and version, harness, and requested model. Each overall comparison lists its full set of task IDs and versions. Harness configurations appear together only for identical sets. If the same task has multiple versions in the archive, the summary creates separate overall combinations, so an unchanged task can appear in multiple comparisons. Each combination includes at most one version of any task. Check the archived price and taxonomy versions when comparing results from different tool releases.

## Archives

Choose the archive directory with `--out`. Each attempt has a unique subdirectory containing `result.json`, `check.json` with the checker's raw output and parsed grade, `harness.stdout.txt`, `harness.stderr.txt`, `workspace.diff`, and the native log files used for accounting in `session-logs/`. The diff uses unified text hunks. Binary and non-regular file changes have a change marker. Archives can contain raw prompts, tool output, and workspace changes.

`results.jsonl` appends each completed attempt. `manifest.json` records the latest invocation's command arguments, selected task and harness versions, and the tool, taxonomy, and price table versions. Each attempt also carries its own versions. `bench summarize <dir> --json` provides the per-task rows under `tasks` and the overall comparison groups under `overall`. JSON uses `null` for unknown values, USD for cost, milliseconds for time, and fractions for success rate and waste share.
