# Token Autopsy Index — Methodology

- **Version:** 0.1.0
- **Inputs:** benchmark results produced by `token-autopsy bench run` (see `docs/benchmarking.md`).
- **Cite as:** Token Autopsy Index Methodology v0.1.0.

This document defines how benchmark results are aggregated into the index. It is published so that
anyone can recompute an index from their own results. Published index numbers are produced with this
method; the method, not the numbers, lives in this repository.

## 1. What the index answers

For a fixed corpus of tasks: **which harness and model completes the work at the lowest cost per
success, and how often does it succeed?** An entry is one `(harness, model)` pair, evaluated on one
corpus version.

## 2. Eligibility

A result set is eligible for an index entry only if all of the following hold:

1. Every task in the corpus was attempted with the same task version for every entry being compared.
2. Each task has at least **3 attempts** per entry (repetitions control for model nondeterminism).
3. Every attempt has a known cost (no unpriced calls, no unknown token classes) — otherwise the entry
   is published as `incomplete` with its known cost shown as a lower bound and is not ranked.
4. No attempt ended in a checker error. Checker errors invalidate the task for that entry.

## 3. Per-task metrics

For entry *e* and task *t* with attempts *A*:

- `successRate(e,t) = passes / |A|`
- `costPerSuccess(e,t) = Σ cost(a) / passes`, undefined when `passes = 0`.
- `wasteShare(e,t) = Σ W-* cost / Σ cost`, using taxonomy v0.1.0 rule totals.
- `medianWallTime(e,t)` over all attempts.

All costs are API-equivalent list prices from the price table version recorded in each result.

## 4. Entry metrics

- **Coverage** — the fraction of corpus tasks with at least one pass.
- **Success rate** — the mean of `successRate(e,t)` over all tasks (each task weighs equally).
- **Index cost** — the geometric mean of `costPerSuccess(e,t)` over the tasks where *e* has at least one
  pass. The geometric mean is used so that one expensive task does not dominate and so that ratios
  between entries are meaningful ("entry X is 1.8× the cost of entry Y").
- **Waste share** — total W-* cost over total cost across all attempts.

## 5. Ranking

Entries are ranked by **index cost**, ascending, among entries with **full coverage**. Entries with
partial coverage are listed separately with their coverage, since a cheaper entry that cannot finish
some tasks is not doing the same work. Success rate is always shown next to cost; the index never
reports cost without the success it bought.

## 6. Versioning and history

- An index snapshot records: methodology version, corpus task versions, taxonomy version, price table
  version, tool version, harness versions, and the date range of the attempts.
- Snapshots are immutable. A change to any of the recorded versions produces a new snapshot, never an
  edit of an old one. Comparisons over time are made only between snapshots with the same corpus task
  versions; a price-table change is reported as a separate re-pricing, not as a change in efficiency.

## 7. Changelog

- 0.1.0 (2026-12-11) — first version.
