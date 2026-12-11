# Test shipping prices

The agent writes tests in `shipping.test.mjs` for the public `shippingCost` function. The checker runs that file against the original module and then three independent variants.

| Criterion ID | Passing requirement |
| --- | --- |
| `protected-files` | `shipping.mjs` matches the starter byte for byte. |
| `original-passes` | The submitted file runs at least one passing test and exits successfully against the original. |
| `free-shipping-boundary` | An assertion fails when the variant charges standard shipping at exactly 5000 cents. |
| `expedited-on-free-order` | An assertion fails when the variant waives the expedited surcharge on an order eligible for free standard shipping. |
| `negative-subtotal` | An assertion fails when the variant accepts negative integer subtotals. |

A variant earns credit only after the tests pass against the original. The tests exercise observable behavior through the export. Coverage percentages and other pricing changes are out of scope.
