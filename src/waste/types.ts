import type { HarnessId, ModelCall } from '../core/types.ts';

export interface Calibration {
  harness: HarnessId;
  harnessVersion: string | null;
  model: string;
  projectPath: string | null;
  prefixTokens: number;
  measuredAt: string;
  source: string;
}

/** Callers may supply calibration metadata alongside a core call when it is available. */
export type AutopsyCall = ModelCall & {
  harnessVersion?: string | null;
  projectPath?: string | null;
};

export interface AutopsyOptions {
  sysPromptThreshold?: number;
}

export type RuleId = 'C-BASE' | 'W-RESEND' | 'W-TOOLFAIL' | 'W-SYSPROMPT' | 'W-SPAWN';

export interface TokenAmounts {
  inputUncached: number | null;
  cacheRead: number | null;
  cacheWrite5m: number | null;
  cacheWrite1h: number | null;
  cacheWriteUntyped: number | null;
  output: number | null;
}

export type CostAmounts = TokenAmounts & { total: number | null };

export interface PricedCall {
  ratesPerMTok: Readonly<Omit<TokenAmounts, 'cacheWriteUntyped'>> | null;
  rateId: string | null;
}

export type PriceCall = (call: ModelCall) => PricedCall;

export interface CostLine {
  ruleId: RuleId;
  bound: 'exact' | 'lower-bound';
  callKey: string;
  sessionId: string;
  tokens: TokenAmounts;
  /** A null total can also indicate that the rule could not be evaluated and allocated no tokens. */
  cost: CostAmounts;
  params?: {
    threshold?: number;
    calibrationSource?: string;
    failedToolIds?: string[];
    duplicateOfSessionId?: string;
  };
}

export interface CostTotals {
  tokens: TokenAmounts;
  cost: CostAmounts;
  /** The sum of priced classes, including those on partially priced lines. */
  knownCost: number;
  /** The number of lines whose total cost is unknown. */
  unknownLineCount: number;
}

export interface Autopsy {
  taxonomyVersion: '0.1.0';
  lines: CostLine[];
  totals: { byRule: Record<RuleId, CostTotals>; overall: CostTotals };
  notes: string[];
}
