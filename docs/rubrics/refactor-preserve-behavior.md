# Share money formatting

The agent extracts amount validation and formatting into `formatMoney(cents)` while preserving the two exported billing functions.

| Criterion ID | Passing requirement |
| --- | --- |
| `protected-files` | `billing.test.mjs` matches the starter byte for byte. |
| `invoice-behavior` | `formatInvoice` preserves the exact invoice text and customer interpolation. It formats dollar amounts with two decimal places and rejects invalid cents with the existing `RangeError` message. |
| `refund-behavior` | `formatRefund` preserves the exact refund text and customer interpolation. It formats dollar amounts with two decimal places and rejects invalid cents with the existing `RangeError` message. |
| `shared-formatting` | A declaration named `formatMoney(cents)` exists. Each exported function declaration calls it directly with `cents` as the wrapper's only use of that argument. |

Out of scope are localization, currency conversion, and whether the helper is exported.
