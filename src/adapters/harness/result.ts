import type { ModelCall } from '../../core/types.ts';

export interface ParseResult {
  calls: ModelCall[];
  skippedLines: number;
  warnings: string[];
  totals?: CodexTotals;
}

export const codexCounterNames = [
  'input_tokens',
  'cached_input_tokens',
  'cache_write_input_tokens',
  'output_tokens',
  'reasoning_output_tokens',
  'total_tokens',
] as const;

export type CodexCounters = Record<(typeof codexCounterNames)[number], number | null>;

export interface CodexTotals {
  /** Cumulative usage before the first per-call usage in the rollout. */
  opening: CodexCounters;
  /** Per-call usage from this rollout. A missing component leaves the sum unknown. */
  observed: CodexCounters;
  /** Cumulative usage at the last usage event in the rollout. */
  final: CodexCounters;
}

export interface CodexParseResult extends ParseResult {
  totals: CodexTotals;
}

export function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
