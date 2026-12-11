import { addDollars, dollarsPerToken, toUsd, zeroDollars, type Dollars } from './money.ts';
import type { CostAmounts, CostTotals, PricedCall, TokenAmounts } from './types.ts';

export type TokenClass = keyof TokenAmounts;
type ByClass<T> = Record<TokenClass, T>;

export const tokenClasses = [
  'inputUncached', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h', 'cacheWriteUntyped', 'output',
] as const satisfies readonly TokenClass[];

function classAmounts<T>(get: (key: TokenClass) => T): ByClass<T> {
  return {
    inputUncached: get('inputUncached'),
    cacheRead: get('cacheRead'),
    cacheWrite5m: get('cacheWrite5m'),
    cacheWrite1h: get('cacheWrite1h'),
    cacheWriteUntyped: get('cacheWriteUntyped'),
    output: get('output'),
  };
}

export function emptyTokens(): TokenAmounts {
  return classAmounts(() => 0);
}

export function callRates({ ratesPerMTok }: PricedCall): ByClass<Dollars | null> {
  return classAmounts((key) => {
    const rate = key === 'cacheWriteUntyped' ? null : ratesPerMTok?.[key];
    return rate == null ? null : dollarsPerToken(rate);
  });
}

interface LineCost {
  classes: ByClass<Dollars | null>;
  knownCost: Dollars;
  total: Dollars | null;
}

export function lineCost(tokens: TokenAmounts, rates: ByClass<Dollars | null>, evaluated: boolean): LineCost {
  let knownCost = zeroDollars;
  let complete = evaluated;
  const classes = classAmounts((key) => {
    const count = tokens[key];
    const rate = rates[key];
    if (count === 0) return zeroDollars;
    if (count === null || rate === null) {
      complete = false;
      return null;
    }
    const cost = { units: BigInt(count) * rate.units, scale: rate.scale };
    knownCost = addDollars(knownCost, cost);
    return cost;
  });
  return { classes, knownCost, total: complete ? knownCost : null };
}

export function usdCosts({ classes, total }: Pick<LineCost, 'classes' | 'total'>): CostAmounts {
  return {
    ...classAmounts((key) => classes[key] === null ? null : toUsd(classes[key])),
    total: total === null ? null : toUsd(total),
  };
}

interface Tally {
  tokens: ByClass<bigint | null>;
  costs: ByClass<Dollars | null>;
  knownCost: Dollars;
  unknownLineCount: number;
}

export function emptyTally(): Tally {
  return { tokens: classAmounts(() => 0n), costs: classAmounts(() => zeroDollars), knownCost: zeroDollars, unknownLineCount: 0 };
}

export function addLine(tally: Tally, tokens: TokenAmounts, cost: LineCost): void {
  for (const key of tokenClasses) {
    const previousTokens = tally.tokens[key];
    const count = tokens[key];
    tally.tokens[key] = previousTokens === null || count === null ? null : previousTokens + BigInt(count);
    const previousCost = tally.costs[key];
    const nextCost = cost.classes[key];
    tally.costs[key] = previousCost === null || nextCost === null ? null : addDollars(previousCost, nextCost);
  }
  tally.knownCost = addDollars(tally.knownCost, cost.knownCost);
  if (cost.total === null) tally.unknownLineCount++;
}

/**
 * `byRule` totals are unknown when any line of that rule could not be evaluated. The overall total is
 * different: every token sits on exactly one line (conservation), so the task's cost is known whenever
 * every token class is priced, even if how that cost splits between rules is partly unknown.
 */
export function finishTally(tally: Tally, totalFrom: 'lines' | 'classes' = 'lines'): CostTotals {
  const total = totalFrom === 'classes'
    ? (tokenClasses.every((key) => tally.costs[key] !== null) ? tally.knownCost : null)
    : (tally.unknownLineCount === 0 ? tally.knownCost : null);
  return {
    tokens: classAmounts((key) => tally.tokens[key] === null ? null : Number(tally.tokens[key])),
    cost: usdCosts({ classes: tally.costs, total }),
    knownCost: toUsd(tally.knownCost),
    unknownLineCount: tally.unknownLineCount,
  };
}
