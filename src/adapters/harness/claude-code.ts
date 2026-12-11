import { basename, dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ModelCall } from '../../core/types.ts';
import { asRecord, readLogRows } from './discover.ts';
import { tokenCount, type ParseResult } from './result.ts';

export async function parseClaudeCode(file: string): Promise<ParseResult> {
  const result: ParseResult = { calls: [], skippedLines: 0, warnings: [] };
  const directory = dirname(file);
  const agentSessionId = basename(directory) === 'subagents'
    ? /^agent-.+(?=\.jsonl$)/.exec(basename(file))?.[0] ?? null
    : null;
  const calls = new Map<string, { call: ModelCall; rawUsage: Record<string, unknown> }>();
  let syntheticRows = 0;

  for await (const { row, line } of readLogRows(file, result)) {
    if (row.type !== 'assistant') continue;
    const message = asRecord(row.message);
    if (message?.model === '<synthetic>') {
      syntheticRows++;
      continue;
    }
    const rawUsage = asRecord(message?.usage);
    if (!rawUsage) continue;

    const loggedSessionId = typeof row.sessionId === 'string' && row.sessionId ? row.sessionId : null;
    const sessionId = agentSessionId ?? loggedSessionId;
    const messageId = message?.id;
    if (!sessionId || typeof messageId !== 'string' || !messageId) {
      result.warnings.push(`Usage at line ${line} has no session or message ID`);
      continue;
    }

    const key = JSON.stringify([sessionId, messageId]);
    const previous = calls.get(key);
    const timestamp = typeof row.timestamp === 'string' && row.timestamp ? row.timestamp : previous?.call.timestamp;
    if (!timestamp) {
      result.warnings.push(`Usage at line ${line} has no timestamp`);
      continue;
    }
    if (previous && !isDeepStrictEqual(previous.rawUsage, rawUsage)) {
      result.warnings.push(`Conflicting usage for message ${messageId} at lines ${previous.call.source.line} and ${line}. Used line ${line}.`);
    }

    const creation = asRecord(rawUsage.cache_creation);
    const outputDetails = asRecord(rawUsage.output_tokens_details);
    const call: ModelCall = {
      harness: 'claude-code',
      sessionId,
      callKey: messageId,
      parentSessionId: agentSessionId ? loggedSessionId ?? basename(dirname(directory)) : null,
      isSubagent: agentSessionId !== null,
      model: typeof message?.model === 'string' ? message.model : null,
      timestamp,
      usage: {
        inputUncached: tokenCount(rawUsage.input_tokens),
        cacheRead: tokenCount(rawUsage.cache_read_input_tokens),
        cacheWrite: tokenCount(rawUsage.cache_creation_input_tokens),
        cacheWrite5m: tokenCount(creation?.ephemeral_5m_input_tokens),
        cacheWrite1h: tokenCount(creation?.ephemeral_1h_input_tokens),
        output: tokenCount(rawUsage.output_tokens),
        reasoning: tokenCount(outputDetails?.thinking_tokens),
      },
      source: { file, line },
    };
    calls.delete(key);
    calls.set(key, { call, rawUsage });
  }

  if (syntheticRows) result.warnings.push(`Excluded ${syntheticRows} synthetic ${syntheticRows === 1 ? 'row' : 'rows'}`);
  result.calls = Array.from(calls.values(), ({ call }) => call);
  return result;
}
