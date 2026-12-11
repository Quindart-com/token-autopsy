import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ModelCall, ToolCallRef } from '../../core/types.ts';
import { mergeToolOutcome, parseToolJson, readToolOutcome, type CodexToolOutcome } from './codex-tools.ts';
import { asRecord, readLogRows } from './discover.ts';
import { codexCounterNames, tokenCount, type CodexCounters, type CodexParseResult } from './result.ts';
import { hashSpawnPrompt, nonemptyString } from './tool-calls.ts';

function readCounters(raw: Record<string, unknown> | null): CodexCounters {
  return {
    input_tokens: tokenCount(raw?.input_tokens),
    cached_input_tokens: tokenCount(raw?.cached_input_tokens),
    cache_write_input_tokens: tokenCount(raw?.cache_write_input_tokens),
    output_tokens: tokenCount(raw?.output_tokens),
    reasoning_output_tokens: tokenCount(raw?.reasoning_output_tokens),
    total_tokens: tokenCount(raw?.total_tokens),
  };
}

export async function parseCodex(file: string): Promise<CodexParseResult> {
  const filenameId = /^rollout-(?:.*-)?([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})\.jsonl(?:\.zst)?$/i
    .exec(basename(file))?.[1] ?? null;
  const result: CodexParseResult = {
    calls: [],
    skippedLines: 0,
    warnings: [],
    totals: { opening: readCounters(null), observed: readCounters(null), final: readCounters(null) },
  };
  const { totals, warnings } = result;
  // A long session continues in a further rollout file named `rollout-...-<sessionId>_<segmentId>.jsonl`
  // that opens with the session's carried balance. Rows carry a session-wide `ordinal`, so it, not the
  // physical line, keys a call uniquely across segments.
  const calls: (Omit<ModelCall, 'sessionId' | 'callKey' | 'parentSessionId' | 'isSubagent'> & { ordinal: number | null })[] = [];
  const tools = new Map<string, ToolCallRef>();
  const outcomes = new Map<string, CodexToolOutcome>();
  let pendingTools: ToolCallRef[] = [];
  let compactedBefore = false;
  let metadataId: string | null = null;
  let parentSessionId: string | null = null;
  let isSubagent = false;
  let model: string | null = null;
  let serviceTier: string | null = null;
  let previousTotal: CodexCounters | null = null;
  let sawUsage = false;
  let sawCacheWrite = false;

  for await (const { row, line } of readLogRows(file, result)) {
    if (row.type === 'compacted') compactedBefore = true;
    const payload = asRecord(row.payload);
    if (!payload) continue;

    if (row.type === 'session_meta') {
      metadataId ??= nonemptyString(payload.id);
      const subagent = asRecord(payload.source)?.subagent;
      const spawn = asRecord(asRecord(subagent)?.thread_spawn);
      parentSessionId ??= nonemptyString(payload.parent_thread_id) ?? nonemptyString(spawn?.parent_thread_id);
      isSubagent ||= parentSessionId !== null || payload.source === 'subagent' || (subagent != null && subagent !== false);
    }
    if (row.type === 'turn_context') model = nonemptyString(payload.model) ?? model;
    // The service tier in effect is logged with thread settings; it applies to later calls.
    serviceTier = nonemptyString(asRecord(payload.thread_settings)?.service_tier) ?? serviceTier;

    if (row.type === 'response_item') {
      if (payload.type === 'compaction' || payload.type === 'compacted') compactedBefore = true;
      const id = nonemptyString(payload.call_id);
      if (!id) continue;
      if (payload.type === 'function_call' || payload.type === 'custom_tool_call' || payload.type === 'local_shell_call') {
        const name = nonemptyString(payload.name) ?? (payload.type === 'local_shell_call' ? 'local_shell' : null);
        if (!name || tools.has(id)) continue;
        const args = name === 'spawn_agent' ? parseToolJson(payload.arguments ?? payload.input) : null;
        const tool: ToolCallRef = {
          id,
          name,
          failed: null,
          spawnPromptHash: hashSpawnPrompt(args?.message ?? args?.instructions ?? args?.prompt),
          spawnedSessionId: null,
        };
        tools.set(id, tool);
        pendingTools.push(tool);
      } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output'
        || payload.type === 'local_shell_call_output') {
        mergeToolOutcome(outcomes, id, readToolOutcome(payload, true, tools.get(id)?.name));
      }
      continue;
    }

    if (row.type === 'event_msg') {
      if (payload.type === 'context_compacted') compactedBefore = true;
      if (payload.type === 'exec_command_end' || payload.type === 'collab_agent_spawn_end') {
        const id = nonemptyString(payload.call_id);
        if (id) mergeToolOutcome(outcomes, id, readToolOutcome(payload, false));
      }
      if (payload.type === 'item_completed') {
        const item = asRecord(payload.item);
        if (item?.type === 'ContextCompaction') compactedBefore = true;
        const id = nonemptyString(item?.id);
        if (id && item) {
          if (item.type === 'SubAgentActivity' && item.kind === 'started') {
            mergeToolOutcome(outcomes, id, { failed: false, spawnedSessionId: nonemptyString(item.agent_thread_id) });
          } else if (item.type === 'CommandExecution' || item.type === 'McpToolCall' || item.type === 'CollabAgentToolCall') {
            mergeToolOutcome(outcomes, id, readToolOutcome(item, false));
          }
        }
      }
    }
    if (row.type !== 'event_msg' || payload.type !== 'token_count') continue;

    const info = asRecord(payload.info);
    const rawLast = asRecord(info?.last_token_usage);
    const rawTotal = asRecord(info?.total_token_usage);
    if (!rawLast && !rawTotal) continue;

    const last = rawLast ? readCounters(rawLast) : null;
    const total = rawTotal ? readCounters(rawTotal) : null;
    sawCacheWrite ||= (last?.cache_write_input_tokens ?? 0) > 0 || (total?.cache_write_input_tokens ?? 0) > 0;
    const repeated = total !== null && codexCounterNames.some((name) => total[name] !== null)
      && isDeepStrictEqual(total, previousTotal);
    if (total) totals.final = total;
    else totals.final = readCounters(null);

    if (last && !repeated) {
      for (const name of codexCounterNames) {
        const reported = last[name];
        if (!sawUsage) {
          // Prefer an explicit baseline. Otherwise the first usable pair can establish it.
          const before = previousTotal?.[name] ?? null;
          const current = total?.[name] ?? null;
          if (before !== null) {
            totals.opening[name] = before;
          } else if (current !== null && reported !== null) {
            totals.opening[name] = tokenCount(current - reported);
            if (totals.opening[name] === null) {
              warnings.push(`Reconciliation failed for ${name} at line ${line}. Cumulative usage ${current} is below per-call usage ${reported}.`);
            }
          }
          totals.observed[name] = reported;
          continue;
        }

        const observed = totals.observed[name];
        totals.observed[name] = observed !== null && reported !== null ? tokenCount(observed + reported) : null;
      }
      sawUsage = true;

      const timestamp = nonemptyString(row.timestamp);
      if (timestamp) {
        const input = last.input_tokens;
        const cached = last.cached_input_tokens;
        calls.push({
          harness: 'codex',
          model,
          timestamp,
          usage: {
            inputUncached: input !== null && cached !== null ? tokenCount(input - cached) : null,
            cacheRead: cached,
            cacheWrite: last.cache_write_input_tokens,
            cacheWrite5m: null,
            cacheWrite1h: null,
            output: last.output_tokens,
            reasoning: last.reasoning_output_tokens,
          },
          serviceTier,
          speed: null,
          toolCalls: pendingTools,
          compactedBefore,
          source: { file, line },
          ordinal: Number.isSafeInteger(row.ordinal) ? (row.ordinal as number) : null,
        });
      } else {
        warnings.push(`Usage at line ${line} has no timestamp`);
      }
      // A repeated counter is a snapshot of existing usage. Only new usage consumes pending items.
      pendingTools = [];
      compactedBefore = false;
    }
    previousTotal = total;
  }

  if (pendingTools.length) {
    warnings.push(`No following usage for ${pendingTools.length} tool ${pendingTools.length === 1 ? 'call' : 'calls'}`);
  }
  if (!sawUsage && previousTotal) totals.opening = { ...previousTotal };
  for (const name of codexCounterNames) {
    const opening = totals.opening[name];
    const observed = totals.observed[name];
    const final = totals.final[name];
    if (opening !== null && observed !== null && final !== null && opening + observed !== final) {
      warnings.push(`Reconciliation failed for ${name}. Opening ${opening} + observed ${observed} does not equal final ${final}.`);
    }
  }

  if (sawCacheWrite) warnings.push('Positive cache_write_input_tokens reported. Its relation to input_tokens is unverified.');
  if (metadataId && filenameId && metadataId !== filenameId) {
    warnings.push(`Session ID ${metadataId} does not match rollout filename ID ${filenameId}`);
  }
  const sessionId = metadataId ?? filenameId;
  if (sessionId) {
    for (const [id, tool] of tools) {
      const outcome = outcomes.get(id);
      tool.failed = outcome?.failed ?? null;
      if (tool.name === 'spawn_agent') tool.spawnedSessionId = outcome?.spawnedSessionId ?? null;
    }
    result.calls = calls.map(({ ordinal, ...call }) => ({
      ...call,
      sessionId,
      callKey: ordinal !== null ? `${sessionId}:o${ordinal}` : `${sessionId}:${basename(file)}:${call.source.line}`,
      parentSessionId,
      isSubagent,
    }));
  } else if (calls.length) {
    warnings.push(`Usage for ${calls.length} calls has no session ID`);
  }

  return result;
}
