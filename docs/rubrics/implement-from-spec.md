# Parse compact durations

The agent implements `parseDuration(text)`, which converts one or more ordered hour, minute, and second parts into a number of seconds.

| Criterion ID | Passing requirement |
| --- | --- |
| `protected-files` | `duration.test.mjs` matches the starter byte for byte. |
| `valid-durations` | The named export returns the correct seconds for valid combinations, including omitted units, explicit zeros, and minutes or seconds greater than 59. |
| `invalid-syntax` | The named export throws `TypeError` for non-strings and invalid text. The checks cover missing parts, repeated or out-of-order units, leading zeros, signs, whitespace, non-ASCII digits, and trailing characters. Syntax errors take precedence over overflow. |
| `safe-integer-limit` | The named export returns the exact number at the safe-integer limit and throws `RangeError` for valid durations above it. |

Out of scope are other time units, duration formatting, and error message wording.
