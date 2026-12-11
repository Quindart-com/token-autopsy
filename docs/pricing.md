# API-equivalent pricing

The price table version is `2026-12-11`. It records Anthropic first-party standard API list prices as of `2026-11-03`. These prices show what the same usage would cost on that API. Subscription plans charge according to their plan terms, independently of this per-token calculation.

| Model ID | Input | Output | Cache read | 5m write | 1h write |
| --- | ---: | ---: | ---: | ---: | ---: |
| `claude-fable-5-2`, `claude-mythos-5-2` | 8.00 | 40.00 | 0.20 | 10.00 | 16.00 |
| `claude-fable-5-1`, `claude-mythos-5-1` | 10.00 | 50.00 | 0.25 | 12.50 | 20.00 |
| `claude-fable-5`, `claude-mythos-5` | 10.00 | 50.00 | 1.00 | 12.50 | 20.00 |
| `claude-opus-5-5` | 4.00 | 20.00 | 0.20 | 5.00 | 8.00 |
| `claude-opus-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6` | 5.00 | 25.00 | 0.50 | 6.25 | 10.00 |
| `claude-sonnet-5-5` | 2.00 | 10.00 | 0.10 | 2.50 | 4.00 |
| `claude-sonnet-5` | 2.00 | 10.00 | 0.20 | 2.50 | 4.00 |
| `claude-sonnet-4-6` | 3.00 | 15.00 | 0.30 | 3.75 | 6.00 |
| `claude-haiku-4-5` | 1.00 | 5.00 | 0.10 | 1.25 | 2.00 |
| `claude-haiku-5-5`, up to 100,000 prompt tokens | 0.10 | 0.50 | 0.01 | 0.125 | 0.20 |
| `claude-haiku-5-5`, above 100,000 prompt tokens | 0.50 | 2.50 | 0.05 | 0.625 | 1.00 |

All table prices are USD per million tokens. Each rate records its source and observation date. The Haiku 5.5 tier applies to the whole call and uses the sum of uncached input, cache-read, and aggregate cache-write tokens. If any of these counts is unknown, the tier and total are unknown.

## Matching and unknown costs

`priceCall()` looks for the exact model ID first. If no entry matches, it strips a trailing bracketed tag such as `[1m]` or a trailing date such as `-20261103` and checks again. This also handles a date and tag on the same ID. `rateId` names the matching table entry, if any. The table currently contains Anthropic rates. OpenAI usage with potentially nonzero tokens has unknown cost.

Standard rates apply to calls whose speed and service tier are each either `standard` or unreported. Calls with a reported nonstandard speed or service tier have unknown cost until the table includes an applicable rate. [Waste taxonomy](taxonomy.md#5-decisions-recorded-for-v01)

A class with a reported count of zero costs zero. A class with an unknown count or a positive count without a rate yields `null`. The total is unknown if any potentially nonzero class has unknown cost. Output already includes reasoning tokens and covers their entire charge.

The two cache-write TTL classes are priced from their reported counts. `cacheWriteUntyped` is `null` when there are writes left without a known TTL, when the split and aggregate disagree, or when incomplete data cannot establish that the known split covers all writes. It is zero when the reported split covers all writes or the reported aggregate establishes that there are no additional writes. An absent TTL count stays `null` in the class breakdown even when the aggregate establishes that the absent class cannot affect the total.

## Arithmetic and updates

Rates are stored as integer nanodollars per token using `bigint`. Multiply a USD-per-million-token rate by 1,000 to obtain that integer. For example, $0.10 per million is 100 nanodollars per token, so three tokens cost exactly 300 nanodollars or $0.0000003. The implementation multiplies counts by the integer rates and sums class costs in `bigint`. Each amount is converted to a JavaScript number in dollars only when returned.

To add a rate, add the exact model ID in `src/pricing/rates.ts` with its source, `asOf` date, and five standard rates. Set `standardServiceTier` if the provider uses another label for its standard tier. For a prompt-size tier, also supply `promptTier.maxStandardTokens` and the five rates for calls above that threshold. Update `PRICE_TABLE_VERSION` and this table when the rates change.
