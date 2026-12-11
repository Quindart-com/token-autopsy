export const PRICE_TABLE_VERSION = '2026-12-11';

const asOf = '2026-11-03';
const source = 'Anthropic published API pricing (standard tier; cache writes 1.25x/2x input, cache reads per model), as of 2026-11-03';

/** Rates in integer nanodollars per token. Divide by 1,000 for USD per million tokens. */
export interface TokenRates {
  readonly inputUncached: bigint;
  readonly output: bigint;
  readonly cacheRead: bigint;
  readonly cacheWrite5m: bigint;
  readonly cacheWrite1h: bigint;
}

export interface PriceRate {
  readonly source: string;
  readonly asOf: string;
  readonly standardServiceTier?: string;
  readonly standard: TokenRates;
  readonly promptTier?: { readonly maxStandardTokens: number; readonly above: TokenRates };
}

function rates(inputUncached: bigint, output: bigint, cacheRead: bigint, cacheWrite5m: bigint, cacheWrite1h: bigint): TokenRates {
  return { inputUncached, output, cacheRead, cacheWrite5m, cacheWrite1h };
}

const fableMythos52 = { source, asOf, standard: rates(8_000n, 40_000n, 200n, 10_000n, 16_000n) };
const fableMythos51 = { source, asOf, standard: rates(10_000n, 50_000n, 250n, 12_500n, 20_000n) };
const fableMythos5 = { source, asOf, standard: rates(10_000n, 50_000n, 1_000n, 12_500n, 20_000n) };
const opus5 = { source, asOf, standard: rates(5_000n, 25_000n, 500n, 6_250n, 10_000n) };

export const PRICE_RATES: ReadonlyMap<string, PriceRate> = new Map<string, PriceRate>([
  ['claude-fable-5-2', fableMythos52],
  ['claude-mythos-5-2', fableMythos52],
  ['claude-fable-5-1', fableMythos51],
  ['claude-mythos-5-1', fableMythos51],
  ['claude-fable-5', fableMythos5],
  ['claude-mythos-5', fableMythos5],
  ['claude-opus-5-5', { source, asOf, standard: rates(4_000n, 20_000n, 200n, 5_000n, 8_000n) }],
  ['claude-opus-5', opus5],
  ['claude-opus-4-8', opus5],
  ['claude-opus-4-7', opus5],
  ['claude-opus-4-6', opus5],
  ['claude-sonnet-5-5', { source, asOf, standard: rates(2_000n, 10_000n, 100n, 2_500n, 4_000n) }],
  ['claude-sonnet-5', { source, asOf, standard: rates(2_000n, 10_000n, 200n, 2_500n, 4_000n) }],
  ['claude-sonnet-4-6', { source, asOf, standard: rates(3_000n, 15_000n, 300n, 3_750n, 6_000n) }],
  ['claude-haiku-4-5', { source, asOf, standard: rates(1_000n, 5_000n, 100n, 1_250n, 2_000n) }],
  ['claude-haiku-5-5', {
    source, asOf, standard: rates(100n, 500n, 10n, 125n, 200n),
    promptTier: { maxStandardTokens: 100_000, above: rates(500n, 2_500n, 50n, 625n, 1_000n) },
  }],
]);
