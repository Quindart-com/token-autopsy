# Add a line count flag

The agent adds `--count` to a file-reading CLI. Default mode prints the trimmed, nonempty lines. Count mode prints the number of those lines.

| Criterion ID | Passing requirement |
| --- | --- |
| `protected-files` | `example.txt` matches the starter byte for byte. |
| `default-output` | A file argument alone yields the expected lines separated and terminated by LF, or empty stdout if there are no lines. The process exits 0 with empty stderr. |
| `count-output` | `--count` followed by a file argument yields just the decimal count and an LF, including `0` for a blank file. The process exits 0 with empty stderr. |
| `usage-errors` | Invalid arguments yield empty stdout, the specified usage line on stderr, and exit 2. |
| `read-errors` | An unreadable file in either mode yields empty stdout, `Cannot read file` followed by LF on stderr, and exit 1. |

The checker exercises both LF and CRLF input. Stdin, multiple files, and additional flags are out of scope.
