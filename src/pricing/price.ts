import type { CallUsage, ModelCall } from '../core/types.ts';
import { PRICE_RATES, type PriceRate, type TokenRates } from './rates.ts';

type PriceClass = keyof TokenRates | 'cacheWriteUntyped';

export interface CallPrice {
  perClass: Record<PriceClass, number | null>;
  total: number | null;
  rateId: string | null;
  reason?: string;
}

function matchRate(model: string | null): { id: string; rate: PriceRate } | null {
  while (model !== null) {
    const rate = PRICE_RATES.get(model);
    if (rate) return { id: model, rate };
    const suffix = /(?:\[[^\[\]]+\]|-\d{8})$/.exec(model);
    if (!suffix) break;
    model = model.slice(0, suffix.index);
  }
  return null;
}

function selectTier(rate: PriceRate, usage: CallUsage): TokenRates | null {
  if (!rate.promptTier) return rate.standard;
  const { inputUncached, cacheRead, cacheWrite } = usage;
  if (inputUncached === null || cacheRead === null || cacheWrite === null) return null;
  const promptTokens = BigInt(inputUncached) + BigInt(cacheRead) + BigInt(cacheWrite);
  return promptTokens <= BigInt(rate.promptTier.maxStandardTokens) ? rate.standard : rate.promptTier.above;
}

function tokenCost(tokens: number | null, rate: bigint | undefined): bigint | null {
  if (tokens === 0) return 0n;
  return tokens === null || rate === undefined ? null : BigInt(tokens) * rate;
}

function dollars(nanodollars: bigint | null): number | null {
  return nanodollars === null ? null : Number(`${nanodollars}e-9`);
}

function unsupportedMode(rate: PriceRate, serviceTier: string | null, speed: string | null): string | null {
  if (speed !== null && speed !== 'standard') return 'unsupported-speed';
  if (serviceTier !== null && serviceTier !== (rate.standardServiceTier ?? 'standard')) return 'unsupported-service-tier';
  return null;
}

export function priceCall(call: ModelCall): CallPrice {
  return priceCallWithRates(call).price;
}

/** Returns the selected call rates alongside the price, including partial and unknown prices. */
export function priceCallWithRates({ model, usage, serviceTier, speed }: ModelCall): {
  price: CallPrice;
  ratesPerMTok: Record<keyof TokenRates, number> | null;
  totalNanodollars: bigint | null;
} {
  const matched = matchRate(model);
  const modeReason = matched ? unsupportedMode(matched.rate, serviceTier, speed) : null;
  const rates = matched && modeReason === null ? selectTier(matched.rate, usage) : null;
  const tierUnknown = matched !== null && modeReason === null && rates === null;
  const { inputUncached, cacheRead, cacheWrite, cacheWrite5m, cacheWrite1h, output } = usage;
  const splitTotal = BigInt(cacheWrite5m ?? 0) + BigInt(cacheWrite1h ?? 0);
  // When the aggregate is known, it establishes whether any writes remain after the reported split.
  const noUntypedWrites = cacheWrite === null
    ? cacheWrite5m !== null && cacheWrite1h !== null
    : BigInt(cacheWrite) === splitTotal;
  const inputCost = tokenCost(inputUncached, rates?.inputUncached);
  const readCost = tokenCost(cacheRead, rates?.cacheRead);
  const write5mCost = tokenCost(cacheWrite5m, rates?.cacheWrite5m);
  const write1hCost = tokenCost(cacheWrite1h, rates?.cacheWrite1h);
  const outputCost = tokenCost(output, rates?.output);
  const perClass = {
    inputUncached: dollars(inputCost),
    cacheRead: dollars(readCost),
    cacheWrite5m: dollars(write5mCost),
    cacheWrite1h: dollars(write1hCost),
    cacheWriteUntyped: noUntypedWrites ? 0 : null,
    output: dollars(outputCost),
  };

  const rateId = modeReason === null ? matched?.id ?? null : null;
  const result: CallPrice = { perClass, total: null, rateId };
  if (!matched) result.reason = 'unknown-model';
  else if (modeReason) result.reason = modeReason;
  else if (tierUnknown) result.reason = 'unknown-prompt-size';
  else if (!noUntypedWrites) result.reason = 'unknown-cache-write-cost';
  else if (inputCost === null || readCost === null || outputCost === null) result.reason = 'unknown-usage';

  let totalNanodollars: bigint | null = null;
  if (noUntypedWrites && inputCost !== null && readCost !== null && outputCost !== null &&
    (write5mCost !== null || cacheWrite5m === null) && (write1hCost !== null || cacheWrite1h === null) &&
    !tierUnknown && modeReason === null) {
    totalNanodollars = inputCost + readCost + (write5mCost ?? 0n) + (write1hCost ?? 0n) + outputCost;
    result.total = dollars(totalNanodollars);
  }
  return {
    price: result,
    totalNanodollars,
    ratesPerMTok: rates === null ? null : {
      inputUncached: Number(rates.inputUncached) / 1_000,
      cacheRead: Number(rates.cacheRead) / 1_000,
      cacheWrite5m: Number(rates.cacheWrite5m) / 1_000,
      cacheWrite1h: Number(rates.cacheWrite1h) / 1_000,
      output: Number(rates.output) / 1_000,
    },
  };
}
