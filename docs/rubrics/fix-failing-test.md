# Fix page counts for partial pages

The agent fixes `pageCount(totalItems, pageSize)` so a partial last page contributes to the page count. The starter includes a failing example.

| Criterion ID | Passing requirement |
| --- | --- |
| `protected-files` | `pages.test.mjs` matches the starter byte for byte. |
| `partial-pages` | The named export rounds up for every checked partial page, including when the entire input fits on one partial page. |
| `exact-and-empty` | The named export returns the exact quotient for evenly filled pages and zero for zero items. |
| `invalid-input` | The named export throws `RangeError` for invalid argument types and values, including missing arguments, unsafe integers, negative item counts, and nonpositive page sizes. |

Out of scope are pagination metadata, error message wording, and CLI behavior.
