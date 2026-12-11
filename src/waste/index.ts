import type { CallUsage, ModelCall } from '../core/types.ts';
import {
  addLine, callRates, emptyTally, emptyTokens, finishTally, lineCost, tokenClasses, usdCosts, type TokenClass,
} from './accounting.ts';
import type {
  Autopsy, AutopsyCall, AutopsyOptions, Calibration, CostLine, PriceCall, RuleId, TokenAmounts,
} from './types.ts';

export type {
  Autopsy, AutopsyCall, AutopsyOptions, Calibration, CostAmounts, CostLine, CostTotals,
  PriceCall, PricedCall, RuleId, TokenAmounts,
} from './types.ts';

const bounds = {
  'W-SPAWN': 'lower-bound',
  'W-TOOLFAIL': 'lower-bound',
  'W-RESEND': 'lower-bound',
  'W-SYSPROMPT': 'exact',
  'C-BASE': 'exact',
} as const satisfies Record<RuleId, CostLine['bound']>;

const writeClasses = ['cacheWrite5m', 'cacheWrite1h', 'cacheWriteUntyped'] as const;
const resendClasses = ['inputUncached', ...writeClasses] as const;
const sysPromptClasses = ['cacheRead', ...writeClasses, 'inputUncached'] as const;

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function timeKey(timestamp: string): string {
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp);
  const milliseconds = Date.parse(!hasZone && timestamp.includes('T') ? `${timestamp}Z` : timestamp);
  if (!Number.isFinite(milliseconds)) return timestamp;
  const seconds = new Date(milliseconds).toISOString().slice(0, -5);
  const fraction = /:\d{2}\.(\d+)/.exec(timestamp)?.[1] ?? '';
  return `${seconds}.${fraction.replace(/0+$/, '')}`;
}

function sessionKey(harness: ModelCall['harness'], sessionId: string): string {
  return `${harness}:${sessionId}`;
}

function callLabel(call: ModelCall): string {
  return `${sessionKey(call.harness, call.sessionId)}/${call.callKey}`;
}

function redundantSessions(calls: readonly AutopsyCall[], notes: Set<string>): Map<string, string | null> {
  const sessions = new Set(calls.map(({ harness, sessionId }) => sessionKey(harness, sessionId)));
  const firstSpawn = new Map<string, string | null>();
  const redundant = new Map<string, string | null>();
  for (const call of calls) {
    for (const { id, spawnPromptHash, spawnedSessionId } of call.toolCalls) {
      if (spawnPromptHash === null) continue;
      const original = firstSpawn.get(spawnPromptHash);
      if (original === undefined) {
        firstSpawn.set(spawnPromptHash, spawnedSessionId);
        continue;
      }
      if (spawnedSessionId === null) {
        notes.add(`W-SPAWN ${callLabel(call)} tool ${id}: redundant spawn has no linked session.`);
        continue;
      }
      const target = sessionKey(call.harness, spawnedSessionId);
      if (!sessions.has(target)) {
        notes.add(`W-SPAWN ${callLabel(call)} tool ${id}: linked session ${spawnedSessionId} has no calls in this task.`);
      } else if (!redundant.has(target)) {
        redundant.set(target, original);
      }
    }
  }
  return redundant;
}

function tokenUsage(usage: CallUsage) {
  const { inputUncached, cacheRead, cacheWrite, output } = usage;
  // When the total is reported but a TTL part is not (providers without a TTL split), the unsplit
  // remainder is carried as cacheWriteUntyped: every token stays accounted, only its TTL is unknown.
  const cacheWrite5m = usage.cacheWrite5m ?? (cacheWrite !== null ? 0 : null);
  const cacheWrite1h = usage.cacheWrite1h ?? (cacheWrite !== null ? 0 : null);
  const splitTotal = BigInt(cacheWrite5m ?? 0) + BigInt(cacheWrite1h ?? 0);
  const writeTotal = cacheWrite !== null ? BigInt(cacheWrite)
    : cacheWrite5m !== null && cacheWrite1h !== null ? splitTotal : null;
  const inconsistent = writeTotal !== null && writeTotal < splitTotal;
  const tokens: TokenAmounts = {
    inputUncached, cacheRead, cacheWrite5m, cacheWrite1h, output,
    cacheWriteUntyped: writeTotal === null || inconsistent ? null : Number(writeTotal - splitTotal),
  };
  const context = inputUncached === null || cacheRead === null || writeTotal === null || inconsistent
    ? null : BigInt(inputUncached) + BigInt(cacheRead) + writeTotal;
  return { tokens, context, inconsistent };
}

function min(left: bigint, right: bigint): bigint {
  return left < right ? left : right;
}

function claim(remaining: TokenAmounts, amount: bigint, order: readonly TokenClass[]): TokenAmounts {
  const claimed = emptyTokens();
  for (const key of order) {
    if (amount === 0n) break;
    const count = remaining[key];
    if (count === null || count === 0) continue;
    const taken = min(BigInt(count), amount);
    claimed[key] = Number(taken);
    remaining[key] = count - claimed[key];
    amount -= taken;
  }
  return claimed;
}

function resendAmount(call: ModelCall, previous: bigint | null | undefined, context: bigint | null, notes: Set<string>): bigint {
  const reason = previous === undefined ? 'no previous call in the session'
    : call.compactedBefore ? 'context was compacted'
    : previous === null || context === null ? 'context size is unknown'
    : context < previous ? 'context size decreased' : null;
  if (reason !== null) notes.add(`W-RESEND ${callLabel(call)}: ${reason}.`);
  const { cacheRead } = call.usage;
  if (reason !== null || context === null || previous == null || cacheRead === null) return 0n;
  const reads = BigInt(cacheRead);
  const paidInput = context - reads;
  return previous <= reads ? 0n : min(previous - reads, paidInput);
}

function matchingCalibrations(call: AutopsyCall, calibrations: readonly Calibration[]): Calibration[] {
  return calibrations.filter((calibration) => calibration.harness === call.harness && calibration.model === call.model &&
    calibration.projectPath === (call.projectPath ?? null) &&
    (calibration.harnessVersion === null || calibration.harnessVersion === call.harnessVersion));
}

/** Partition one task's reported usage and price its allocations at the original call rates. */
export function autopsy(
  calls: readonly AutopsyCall[],
  calibrations: readonly Calibration[],
  options: AutopsyOptions,
  price: PriceCall,
): Autopsy {
  const threshold = options.sysPromptThreshold ?? 10_000;
  if (!Number.isSafeInteger(threshold) || threshold < 0) throw new RangeError('Expected a nonnegative integer system prompt threshold.');
  const ordered = calls.map((call) => ({ call, time: timeKey(call.timestamp) }));
  const notes = new Set<string>();
  ordered.sort((a, b) => compareText(a.time, b.time) || compareText(a.call.callKey, b.call.callKey) ||
    compareText(a.call.sessionId, b.call.sessionId) || compareText(a.call.harness, b.call.harness));
  const redundant = redundantSessions(ordered.map(({ call }) => call), notes);
  // A stable sort groups sessions while preserving their chronological order.
  ordered.sort((a, b) => compareText(a.call.sessionId, b.call.sessionId));

  const lines: CostLine[] = [];
  const previousContext = new Map<string, bigint | null>();
  const overall = emptyTally();
  const byRule = {
    'W-SPAWN': emptyTally(), 'W-TOOLFAIL': emptyTally(), 'W-RESEND': emptyTally(),
    'W-SYSPROMPT': emptyTally(), 'C-BASE': emptyTally(),
  };

  for (const { call } of ordered) {
    const { callKey, sessionId } = call;
    const session = sessionKey(call.harness, sessionId);
    const { tokens: remaining, context, inconsistent } = tokenUsage(call.usage);
    const previous = previousContext.get(session);
    previousContext.set(session, context);
    if (inconsistent) notes.add(`${callLabel(call)}: reported cache write total is smaller than the TTL counts.`);
    const rates = callRates(price(call));

    function add(ruleId: RuleId, tokens: TokenAmounts, params?: CostLine['params'], evaluated = true): void {
      const cost = lineCost(tokens, rates, evaluated);
      const line: CostLine = { ruleId, bound: bounds[ruleId], callKey, sessionId, tokens, cost: usdCosts(cost) };
      if (params !== undefined) line.params = params;
      lines.push(line);
      addLine(byRule[ruleId], tokens, cost);
      addLine(overall, tokens, cost);
    }

    const original = redundant.get(session);
    if (original !== undefined) {
      const claimed = emptyTokens();
      for (const key of tokenClasses) {
        const count = remaining[key];
        if (count === null) continue;
        claimed[key] = count;
        remaining[key] = 0;
      }
      add('W-SPAWN', claimed, original === null ? undefined : { duplicateOfSessionId: original });
    } else {
      const failedToolIds = call.toolCalls.filter((tool) => tool.failed === true).map((tool) => tool.id);
      if (failedToolIds.length > 0) {
        const { output } = remaining;
        if (output === null) {
          add('W-TOOLFAIL', emptyTokens(), { failedToolIds }, false);
          notes.add(`W-TOOLFAIL ${callLabel(call)}: output token count is unknown.`);
        } else {
          const share = BigInt(output) * BigInt(failedToolIds.length) / BigInt(call.toolCalls.length);
          if (share > 0n) add('W-TOOLFAIL', claim(remaining, share, ['output']), { failedToolIds });
        }
      }

      const resent = resendAmount(call, previous, context, notes);
      if (resent > 0n) add('W-RESEND', claim(remaining, resent, resendClasses));

      const matches = matchingCalibrations(call, calibrations);
      const calibration = matches[0];
      const params: CostLine['params'] = { threshold };
      if (calibration === undefined || matches.some((match) => match.prefixTokens !== calibration.prefixTokens)) {
        const reason = calibration === undefined ? 'no matching calibration' : 'matching calibrations disagree';
        notes.add(`W-SYSPROMPT ${session} (${call.model ?? 'unknown model'}): ${reason}.`);
        add('W-SYSPROMPT', emptyTokens(), params, false);
      } else if (calibration.prefixTokens > threshold) {
        params.calibrationSource = calibration.source;
        if (context === null) {
          notes.add(`W-SYSPROMPT ${callLabel(call)}: context size is unknown.`);
          add('W-SYSPROMPT', emptyTokens(), params, false);
        } else {
          const excess = BigInt(calibration.prefixTokens) - BigInt(threshold);
          const claimed = claim(remaining, min(excess, context), sysPromptClasses);
          if (sysPromptClasses.some((key) => claimed[key] !== 0)) add('W-SYSPROMPT', claimed, params);
        }
      }
    }
    add('C-BASE', remaining);
  }

  return {
    taxonomyVersion: '0.1.0',
    lines,
    totals: {
      byRule: {
        'W-SPAWN': finishTally(byRule['W-SPAWN']), 'W-TOOLFAIL': finishTally(byRule['W-TOOLFAIL']),
        'W-RESEND': finishTally(byRule['W-RESEND']), 'W-SYSPROMPT': finishTally(byRule['W-SYSPROMPT']),
        'C-BASE': finishTally(byRule['C-BASE']),
      },
      overall: finishTally(overall, 'classes'),
    },
    notes: [...notes],
  };
}
