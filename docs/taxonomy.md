# Token Autopsy Waste Taxonomy

- **Version:** 0.1.0
- **Status:** Published. Rule ids are stable; a definition changes only with a version bump.
- **Cite as:** Token Autopsy Waste Taxonomy v0.1, rule `<RULE-ID>`.

## 1. Purpose

This document defines how the token cost of an AI agent task is divided into ordinary spend and named
kinds of waste. Every cost line Token Autopsy prints cites exactly one rule id from this document.

## 2. Terms

- **Task** — one unit of work requested by a person, from the first prompt to the final answer. In M1 a
  task is one T3 Code thread.
- **Run** — one prompt-to-answer cycle inside a task.
- **Session** — one harness-native conversation (one Claude Code session file, one Codex rollout). A
  sub-agent has its own session.
- **Call** — one request to a model, with usage as reported by the harness log for that request.
- **Token classes** — every call's usage is split into five classes, priced separately:
  `input_uncached`, `cache_read`, `cache_write_5m`, `cache_write_1h` (or `cache_write` where the provider
  has no TTL split), and `output` (which includes reasoning tokens).
- **Context size of a call** — `C(i) = input_uncached + cache_read + cache_write` of call *i*.
- **Unknown** — a value the harness did not report. Unknown is never treated as zero. A rule whose inputs
  are unknown yields an `unknown` line, not a zero line.

## 3. Accounting invariants

1. **Conservation.** For every call and every token class, the tokens assigned to all rules sum exactly to
   the reported tokens. Nothing is counted twice and nothing is dropped.
2. **Precedence.** When more than one rule could claim the same tokens, the rule earlier in this order
   wins: `W-SPAWN` > `W-TOOLFAIL` > `W-RESEND` > `W-SYSPROMPT` > `C-BASE`.
3. **Bound type.** Each rule line states whether it is `exact` or a `lower-bound`. A rule never produces an
   upper bound or an estimate.
4. **Pricing.** Cost = tokens × the rate for that model and token class from the versioned price table.
   If the model or class has no rate, the cost is `unknown`; the token count is still shown.

## 4. Rules

### C-BASE — Ordinary spend

- **Definition.** All tokens of all calls in the task that no `W-*` rule claims.
- **Formula.** `C-BASE[class] = reported[class] − Σ W-*[class]`, per call, summed over the task.
- **Bound.** exact (given the other rules).

### W-RESEND — Context re-sent without a cache hit

- **Definition.** Input tokens that had already been sent in the previous call of the same session, but
  were paid at the uncached or cache-write rate instead of the cache-read rate. Causes include cache
  expiry between calls, cache-breaking edits to earlier context, and harnesses that do not cache.
- **Applies to.** Call *i* > 1 in a session, where the previous call *i−1* is in the same session and no
  compaction happened between them, and `C(i) ≥ C(i−1)` (context only grew, so the conversation was
  appended to rather than rewritten).
- **Formula.** `resent(i) = min( max(0, C(i−1) − cache_read(i)), input_uncached(i) + cache_write(i) )`.
  Tokens are taken from `input_uncached` first, then `cache_write`.
- **Bound.** lower-bound. It counts only the previous call's context, not the previous call's output that
  became part of the next input.
- **Assumption, stated plainly.** Call *i* begins with the full input of call *i−1*. This holds for
  append-only agent loops; the rule does not apply when the conditions above are not met.

### W-TOOLFAIL — Failed tool call

- **Definition.** Tokens spent issuing a tool call that the harness reports as failed.
- **Applies to.** Each tool call whose result the harness log marks as an error (for example
  `is_error: true` on a tool result, or a non-zero exit code on a command).
- **Formula.** The output tokens of the call that issued the failed tool call. If that call issued *n*
  tool calls and *k* failed, the rule claims `output(i) × k / n`, rounded down.
- **Bound.** lower-bound. The tokens spent reading the error result in the following call are not
  reported per tool result and are not counted.

### W-SYSPROMPT — Over-long fixed prompt

- **Definition.** The part of the fixed prompt prefix (system prompt, tool definitions, and project
  instruction files) above a threshold *T*, re-paid on every call of the session.
- **Measurement.** The prefix size *P* is measured, not estimated, with a
  calibration run: one call with a one-word prompt, for the same harness version, model and project
  directory. The first call's reported context size is *P*. Calibrations are stored with their provenance.
  With no matching calibration, the rule yields `unknown`.
- **Threshold.** *T* = 10,000 tokens by default (configurable; every line cites the *T* used).
- **Formula.** `E = max(0, P − T)`. For each call, the rule claims `min(E, C(i))` tokens, taken from
  `cache_read` first, then `cache_write`, then `input_uncached`.
- **Bound.** exact, given the calibration.

### W-SPAWN — Redundant sub-agent spawn

- **Definition.** A sub-agent spawned with the same instructions as an earlier sub-agent in the same task.
- **Applies to.** A sub-agent whose spawn prompt, after whitespace normalization, is byte-identical to the
  spawn prompt of an earlier sub-agent in the same task.
- **Formula.** All tokens of all calls in the redundant sub-agent's session.
- **Bound.** lower-bound. Near-duplicate spawns are not counted in v0.1.

## 5. Decisions recorded for v0.1

1. `W-SYSPROMPT` is measured by calibration runs, never inferred from ordinary calls, because the
   harness logs do not report the fixed prefix separately. Default *T* = 10,000 tokens.
2. `W-TOOLFAIL` counts the issuing call's output share as a lower bound. Reading the error result is
   left uncounted until a per-result size is reported by a harness.
3. `W-SPAWN` counts only byte-identical normalized instructions. A spawn whose result goes unused is a
   candidate for a later version; "unused" is not observable from the logs with certainty.
4. Calls served at a non-standard speed or service tier (for example fast mode) are priced only when
   the price table has a rate for that tier; otherwise their cost is `unknown`.

## 6. Reading the numbers

Dollar figures are API-equivalent list prices: what the reported usage would cost at the provider's
published per-token rates. Subscription plans are not billed per token, so for them the figure is a
comparable measure of consumption, not an invoice.

## 7. Changelog

- 0.1.0 (2026-12-11) — first published version: C-BASE, W-RESEND, W-TOOLFAIL, W-SYSPROMPT, W-SPAWN.
