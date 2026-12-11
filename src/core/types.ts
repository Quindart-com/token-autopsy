/**
 * Core contract shared by every adapter, the store and the waste engine.
 *
 * Unknown is `null`, never 0. A field is a number only when the harness log
 * reported it explicitly for that call.
 */

export type HarnessId = 'claude-code' | 'codex';

/** Token counts for one model call, normalized across providers. */
export interface CallUsage {
  /** Input tokens billed at the normal (uncached) rate. Excludes cache reads and writes. */
  inputUncached: number | null;
  /** Input tokens served from the prompt cache. */
  cacheRead: number | null;
  /** Input tokens written to the prompt cache, total across TTLs. */
  cacheWrite: number | null;
  /** Cache writes with a ~5 minute TTL (Anthropic). Null where the provider has no such split. */
  cacheWrite5m: number | null;
  /** Cache writes with a ~1 hour TTL (Anthropic). Null where the provider has no such split. */
  cacheWrite1h: number | null;
  /** Output tokens, INCLUDING any reasoning/thinking tokens. */
  output: number | null;
  /** Reasoning/thinking tokens; a subset of `output`, reported for breakdown only. */
  reasoning: number | null;
}

/** Where a record came from, so every number can be traced back to a log line. */
export interface SourceRef {
  file: string;
  /** 1-based line number in the source file. */
  line: number;
}

/** A tool call the model issued in a call's response. */
export interface ToolCallRef {
  /** Harness-native tool call id (e.g. Anthropic `tool_use.id`, Codex `call_id`). */
  id: string;
  name: string;
  /**
   * True when the harness log reports the result as an error (Anthropic `is_error`,
   * non-zero exit code, explicit failure). False on explicit success. Null when no result
   * or no outcome was logged.
   */
  failed: boolean | null;
  /**
   * For a sub-agent spawn: SHA-256 hex of the spawn instructions after whitespace
   * normalization (trim, collapse runs of whitespace to one space). Null otherwise.
   * The instructions themselves are never stored.
   */
  spawnPromptHash: string | null;
  /** For a sub-agent spawn: the spawned session id, when the log links it. */
  spawnedSessionId: string | null;
}

/** One request to a model, as reported by the harness's own session log. */
export interface ModelCall {
  harness: HarnessId;
  /** Harness-native session id (Claude Code sessionId, Codex session/rollout id). */
  sessionId: string;
  /** Stable per-call key used for de-duplication within a session. */
  callKey: string;
  /** Session that spawned this one, when this session is a sub-agent. */
  parentSessionId: string | null;
  isSubagent: boolean;
  /** Model id exactly as reported. Null if not reported. */
  model: string | null;
  /** ISO-8601 timestamp of the call's completion as logged. */
  timestamp: string;
  usage: CallUsage;
  /** Provider service tier as logged (e.g. Anthropic `standard`, OpenAI `default`/`priority`). Null if not logged. */
  serviceTier: string | null;
  /** Output speed mode as logged (e.g. Anthropic `standard` / `fast`). Null if not logged. */
  speed: string | null;
  /** Tool calls issued in this call's response, in order. Empty when none. */
  toolCalls: ToolCallRef[];
  /**
   * True when the harness logged a context compaction (or other history rewrite) between
   * the previous call of this session and this one.
   */
  compactedBefore: boolean;
  source: SourceRef;
}

/** Item kinds taken from T3 turn items that the waste engine cares about. */
export type TaskItemKind =
  | 'user_message'
  | 'assistant_message'
  | 'tool_call'
  | 'subagent'
  | 'compaction'
  | 'error'
  | 'other';

export interface TaskItem {
  id: string;
  kind: TaskItemKind;
  /** T3's raw item type, kept verbatim. */
  rawType: string;
  ordinal: number;
  status: string;
  /** For tool calls: the tool or command name, if known. */
  toolName: string | null;
  /** True when T3 marks the item as failed. Null when T3 does not say. */
  failed: boolean | null;
  startedAt: string | null;
  completedAt: string | null;
}

/** A harness-native session linked to a run; the join key to ModelCall.sessionId. */
export interface TaskHarnessSession {
  harness: HarnessId;
  sessionId: string;
}

/** One run (user prompt to final answer) inside a T3 thread. */
export interface TaskRun {
  id: string;
  ordinal: number;
  harness: HarnessId | null;
  /** Raw T3 provider/driver id, kept verbatim even when not a supported harness. */
  driver: string | null;
  model: string | null;
  /**
   * Harness-native sessions this run is linked to. A run can span harnesses when an attempt
   * on one harness was superseded by an attempt on another.
   */
  harnessSessions: TaskHarnessSession[];
  startedAt: string | null;
  completedAt: string | null;
  items: TaskItem[];
}

/** A task is one T3 thread. */
export interface Task {
  id: string;
  title: string | null;
  projectPath: string | null;
  createdAt: string | null;
  runs: TaskRun[];
  /** Items T3 recorded with no run (e.g. native sub-agent child threads). */
  unassignedItems: TaskItem[];
}
