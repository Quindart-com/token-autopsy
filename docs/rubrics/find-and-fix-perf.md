# Speed up ordered string deduplication

The agent speeds up `uniqueLabels(labels)` while preserving first-occurrence order and exact string equality.

| Criterion ID | Passing requirement |
| --- | --- |
| `protected-files` | `labels.test.mjs` matches the starter byte for byte. |
| `ordered-unique-labels` | The named export returns a new array with the expected unique strings in order and leaves the input unchanged. Checks include empty input, case differences, and special string values. |
| `large-input` | The same contract holds for 120,000 distinct labels plus duplicates. The grading subprocess returns the complete correct result within 3.5 seconds. |

The checker uses a fixed large input. Algorithm choice, memory targets, and inputs other than arrays of strings are out of scope.
