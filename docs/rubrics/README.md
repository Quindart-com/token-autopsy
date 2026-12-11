# Benchmark rubrics

Each task has a fixed prompt and starter workspace in `bench/corpus/<task-id>/`. Give the agent the exact `prompt` from `task.json` and a fresh copy of `workspace/`. Run `node check.mjs <workspaceDir>` from the trusted task directory after the run. Keep the checker, shared grading code, and `hidden/` outside the agent's workspace.

Each rubric gives the task goal, the criterion IDs returned by the checker, the requirements for a pass, and the scope of the evaluation. All criteria must pass. The checker prints a single JSON report with a top-level `pass` and a list of criteria, each with an `id`, `pass`, and `detail`. Exit codes are `0` for pass, `1` for fail, and `2` for a checker error.

The integer `version` in `task.json` starts at 1. Any change to the prompt, starter workspace, or checks bumps the task version. This includes changes to shared grading code for tasks whose checks use it. Results for a task are comparable only within the same version.

Run `node bench/corpus/validate.mjs` from the repository root to check that every starter fails and every reference solution passes.

| Task | Category | Goal |
| --- | --- | --- |
| [fix-failing-test](fix-failing-test.md) | Bug fix | Count partial pages |
| [implement-from-spec](implement-from-spec.md) | Implementation | Parse compact durations |
| [add-cli-flag](add-cli-flag.md) | CLI change | Count nonempty lines |
| [refactor-preserve-behavior](refactor-preserve-behavior.md) | Refactor | Share money formatting |
| [find-and-fix-perf](find-and-fix-perf.md) | Performance | Deduplicate labels in order |
| [write-tests](write-tests.md) | Test writing | Test shipping prices |
