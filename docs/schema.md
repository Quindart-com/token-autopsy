# Local SQLite store

The default database is `~/.token-autopsy/store.sqlite`. Set `TOKEN_AUTOPSY_HOME` to use a different directory, or pass the database filename to `openStore(path)`. Opening a v1 store adds the calibrations table and updates the schema version in one transaction. New stores start at v2. The store rejects unsupported schema versions before changing the database.

SQL `NULL` means unknown or unreported. An explicit zero token count remains `0`, and an explicit false boolean remains `0`. The same distinction holds inside the JSON totals and when `readCalls()` reconstructs a call.

## `meta`

| Column | Meaning |
| --- | --- |
| `key` | Unique metadata key. |
| `value` | Text value. The `schema_version` row contains `2`. |

## `sources`

One row for each successfully ingested file.

| Column | Meaning |
| --- | --- |
| `file` | Absolute log path and primary key. |
| `harness` | Harness that produced the file. |
| `size` | File size in bytes when parsed. |
| `mtime_ms` | File modification time in milliseconds since the Unix epoch, including any fractional part. |
| `parsed_at` | UTC timestamp of the last successful ingest of the file. |
| `skipped_lines` | Number of lines the parser skipped. |
| `warnings_json` | JSON array of parser warnings. |
| `totals_json` | JSON object of parser reconciliation counters, or `NULL` when the parser exposes no totals. Codex provides `opening`, `observed`, and `final` counters for the segment. |
| `first_timestamp` | Earliest valid parsed call completion time in the source, normalized to UTC with fractional precision preserved. `NULL` if no usable timestamp was present. |

Ingest skips a log when both its size and modification time match the stored source. When either changes, the new source metadata, call occurrences, and tool calls replace the old records in one transaction. If a file changes during parsing, the following ingest can retry it. Logs that vanish from the configured roots are reported and their previous records remain in the store.

The ingest summary counts discovered files in `filesScanned` and committed replacements in `filesParsed`. `filesSkipped` is the difference. `callsAdded` counts new `(harness, call_key)` pairs. A copied occurrence or a replacement with the same key contributes zero. `warnings` includes file paths for warnings reported during the pass, and `vanishedFiles` lists missing paths.

## `sessions`

The primary key is `(harness, session_id)`. Session metadata is recomputed from the remaining occurrences when a source is replaced.

| Column | Meaning |
| --- | --- |
| `harness` | Harness that owns the session. |
| `session_id` | Harness-native session identifier. |
| `parent_session_id` | Known parent session ID, or `NULL`. If occurrences disagree, the earliest source with a known parent supplies this value, with ties resolved by file path and line. The parent may lack a local source. |
| `is_subagent` | `1` if an occurrence identifies the session as a subagent, otherwise `0`. |

## `call_occurrences`

One row per `(harness, call_key, source_file)`. If a parser reports the same key multiple times in one file, the earliest reported source line supplies the stored occurrence.

| Column | Meaning |
| --- | --- |
| `harness` | Harness that reported usage. |
| `call_key` | Stable harness-specific call identifier. |
| `source_file` | Path referencing `sources.file`. |
| `source_line` | One-based line in the file. |
| `session_id` | Session ID reported by the occurrence. Together with `harness`, references `sessions`. |
| `parent_session_id` | Parent session ID reported by this occurrence, or `NULL`. |
| `is_subagent` | Occurrence's subagent flag, encoded as `1` or `0`. |
| `model` | Model ID as reported, or `NULL`. |
| `service_tier` | Provider service tier as reported, or `NULL`. |
| `speed` | Output speed mode as reported, or `NULL`. |
| `timestamp` | Completion timestamp as reported. |
| `input_uncached` | Number of uncached input tokens. |
| `cache_read` | Number of cached input tokens read. |
| `cache_write` | Number of cache-write tokens across all TTLs. |
| `cache_write_5m` | Number of cache-write tokens with a five-minute TTL. |
| `cache_write_1h` | Number of cache-write tokens with a one-hour TTL. |
| `output` | Number of output tokens, including reasoning tokens. |
| `reasoning` | Reported reasoning tokens within `output`. |
| `compacted_before` | `1` when the harness reported a context compaction or history rewrite before the call, otherwise `0`. |

## `tool_calls`

The primary key is `(harness, call_key, source_file, idx)`. Removing an occurrence removes its tool rows.

| Column | Meaning |
| --- | --- |
| `harness` | Harness of the issuing call. |
| `call_key` | Key of the issuing call. |
| `source_file` | Source path of the issuing occurrence. Together with `harness` and `call_key`, references `call_occurrences`. |
| `idx` | Zero-based tool position within the issuing occurrence. |
| `tool_id` | Harness-native tool call ID. |
| `name` | Name of the tool. |
| `failed` | `1` for reported failure, `0` for reported success, or `NULL` when the outcome is unknown. |
| `spawn_prompt_hash` | SHA-256 hex digest of the whitespace-normalized spawn instructions, or `NULL`. The instructions are omitted. |
| `spawned_session_id` | Linked child session ID, or `NULL`. |

## `calls` view

The view exposes the columns of `call_occurrences` for one row per `(harness, call_key)`. A Claude Code response may appear under the same message ID in several files after a resume or fork. Its canonical occurrence comes from the file with the earliest `sources.first_timestamp`. Unknown timestamps sort after known timestamps. Ties use `source_file` in ascending order. The rule depends on the source contents and path, so re-ingesting an unchanged original preserves the same canonical source.

Join tool rows on all three columns `(harness, call_key, source_file)` to attach tools from the canonical occurrence. `readCalls({ harness, sessionId })` uses that join and returns tools in `idx` order. Either filter may be omitted. The returned calls use the resolved session metadata from `sessions`.

## `calibrations`

One measurement per `(harness, session_id)`. Measurements retain their provenance independently of subsequent ingests.

| Column | Meaning |
| --- | --- |
| `harness` | Harness used for calibration. |
| `harness_version` | Version reported by the harness executable. |
| `model` | Model ID reported by the first call. |
| `project_path` | Normalized absolute calibration working directory. |
| `prefix_tokens` | Sum of uncached input, cache reads, and aggregate cache writes for the first call. |
| `measured_at` | UTC timestamp when the measurement was recorded. |
| `source` | Filename and line of the call used for the measurement. |
| `session_id` | Native session used for the calibration. |
