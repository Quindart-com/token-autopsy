import { basename, dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ModelCall, ToolCallRef } from '../../core/types.ts';
import { asRecord, readLogRows } from './discover.ts';
import { tokenCount, type ParseResult } from './result.ts';
import { hashSpawnPrompt, nonemptyString } from './tool-calls.ts';

function isSpawn(name: string): boolean {
  return name === 'Agent' || name === 'Task';
}

function resultAgentId(block: Record<string, unknown>, toolUseResult: unknown): string | null {
  const agentId = nonemptyString(block.agentId) ?? nonemptyString(asRecord(toolUseResult)?.agentId);
  if (agentId) return agentId;

  const content = Array.isArray(block.content) ? block.content : [{ text: block.content }];
  for (const item of content) {
    const text = nonemptyString(asRecord(item)?.text);
    const match = text && /^agentId: ([\w-]+)(?:\s|$)/m.exec(text);
    if (match) return match[1]!;
  }
  return null;
}

export async function parseClaudeCode(file: string): Promise<ParseResult> {
  const result: ParseResult = { calls: [], skippedLines: 0, warnings: [] };
  const directory = dirname(file);
  const agentSessionId = basename(directory) === 'subagents'
    ? /^agent-.+(?=\.jsonl$)/.exec(basename(file))?.[0] ?? null
    : null;
  const calls = new Map<string, { call: ModelCall; rawUsage: Record<string, unknown> }>();
  const toolsByMessage = new Map<string, Map<string, ToolCallRef>>();
  const toolResults = new Map<string, { failed: boolean; agentId: string | null }>();
  const compactedSessions = new Set<string | null>();
  let syntheticRows = 0;

  for await (const { row, line } of readLogRows(file, result)) {
    const loggedSessionId = nonemptyString(row.sessionId);
    const sessionId = agentSessionId ?? loggedSessionId;
    if ((row.type === 'system' && row.subtype === 'compact_boundary') || row.isCompactSummary === true) {
      compactedSessions.add(sessionId);
    }

    const message = asRecord(row.message);
    const content: unknown[] = Array.isArray(message?.content) ? message.content : [];
    if (row.type === 'user') {
      const blocks = content.map(asRecord).filter(
        (block): block is Record<string, unknown> => block?.type === 'tool_result',
      );
      for (const block of blocks) {
        const id = nonemptyString(block.tool_use_id);
        if (!id) continue;
        const previous = toolResults.get(id);
        toolResults.set(id, {
          failed: previous?.failed === true || block.is_error === true,
          agentId: previous?.agentId ?? resultAgentId(block, blocks.length === 1 ? row.toolUseResult : null),
        });
      }
      continue;
    }

    if (row.type !== 'assistant') continue;
    if (message?.model === '<synthetic>') {
      syntheticRows++;
      continue;
    }
    const rawUsage = asRecord(message?.usage);
    const messageId = nonemptyString(message?.id);
    if (!sessionId || !messageId) {
      if (rawUsage) result.warnings.push(`Usage at line ${line} has no session or message ID`);
      continue;
    }

    const key = JSON.stringify([sessionId, messageId]);
    let tools = toolsByMessage.get(key);
    for (const item of content) {
      const block = asRecord(item);
      if (block?.type !== 'tool_use') continue;
      const id = nonemptyString(block.id);
      const name = nonemptyString(block.name);
      if (!id || !name || tools?.has(id)) continue;
      if (!tools) {
        tools = new Map();
        toolsByMessage.set(key, tools);
      }
      tools.set(id, {
        id,
        name,
        failed: null,
        spawnPromptHash: isSpawn(name) ? hashSpawnPrompt(asRecord(block.input)?.prompt) : null,
        spawnedSessionId: null,
      });
    }
    if (!rawUsage) continue;

    const previous = calls.get(key);
    const timestamp = typeof row.timestamp === 'string' && row.timestamp ? row.timestamp : previous?.call.timestamp;
    if (!timestamp) {
      result.warnings.push(`Usage at line ${line} has no timestamp`);
      continue;
    }
    if (previous && !isDeepStrictEqual(previous.rawUsage, rawUsage)) {
      result.warnings.push(`Conflicting usage for message ${messageId} at lines ${previous.call.source.line} and ${line}. Used line ${line}.`);
    }

    let compactedBefore = previous?.call.compactedBefore ?? false;
    if (!previous) {
      const unscopedBoundary = compactedSessions.delete(null);
      compactedBefore = compactedSessions.delete(sessionId) || unscopedBoundary;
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
      serviceTier: typeof rawUsage.service_tier === 'string' ? rawUsage.service_tier : null,
      speed: typeof rawUsage.speed === 'string' ? rawUsage.speed : null,
      toolCalls: [],
      compactedBefore,
      source: { file, line },
    };
    calls.delete(key);
    calls.set(key, { call, rawUsage });
  }

  if (syntheticRows) result.warnings.push(`Excluded ${syntheticRows} synthetic ${syntheticRows === 1 ? 'row' : 'rows'}`);
  for (const [key, { call }] of calls) {
    for (const tool of toolsByMessage.get(key)?.values() ?? []) {
      const outcome = toolResults.get(tool.id);
      tool.failed = outcome?.failed ?? null;
      const agentId = isSpawn(tool.name) ? outcome?.agentId : null;
      if (agentId) tool.spawnedSessionId = agentId.startsWith('agent-') ? agentId : `agent-${agentId}`;
      call.toolCalls.push(tool);
    }
    result.calls.push(call);
  }
  return result;
}
