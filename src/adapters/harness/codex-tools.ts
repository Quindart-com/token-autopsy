import { asRecord } from './discover.ts';
import { nonemptyString } from './tool-calls.ts';

type RecordData = Record<string, unknown>;

export interface CodexToolOutcome {
  failed: boolean | null;
  spawnedSessionId: string | null;
}

export function parseToolJson(value: unknown): RecordData | null {
  if (typeof value !== 'string') return asRecord(value);
  if (!value.trimStart().startsWith('{')) return null;
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return null;
  }
}

function explicitFailure(record: RecordData | null): boolean | null {
  if (!record) return null;
  const { exit_code: exitCode, is_error: isError, isError: mcpError, error, success, ok, status } = record;
  if ((typeof exitCode === 'number' && Number.isInteger(exitCode) && exitCode !== 0)
    || isError === true || mcpError === true || success === false || ok === false
    || error === true || nonemptyString(error) || asRecord(error)
    || status === 'failed' || status === 'error') return true;
  if (exitCode === 0 || isError === false || mcpError === false || success === true || ok === true
    || status === 'completed' || status === 'success' || status === 'succeeded') return false;
  return null;
}

function combineFailures(first: boolean | null, second: boolean | null): boolean | null {
  return first === true || second === true ? true : first ?? second;
}

function commandFailure(text: string): boolean | null {
  const match = /^(?:Chunk ID: [^\r\n]+\r?\n)?(?:Wall time: [^\r\n]+\r?\n)?Process exited with code (-?\d+)(?:\r?\n|$)/.exec(text);
  return match ? Number(match[1]) !== 0 : null;
}

export function readToolOutcome(payload: RecordData, isOutput: boolean, toolName?: string): CodexToolOutcome {
  let failed: boolean | null = null;
  let spawnedSessionId: string | null = null;
  const inspected = [payload, asRecord(payload.result)];
  if (isOutput) {
    const output = Array.isArray(payload.output) ? payload.output : [payload.output];
    const header = asRecord(output[0])?.text ?? output[0];
    if (toolName === 'exec' && typeof header === 'string') {
      const scriptStatus = /^Script (completed|failed)\r?\nWall time:? /.exec(header)?.[1];
      if (scriptStatus) failed = scriptStatus === 'failed';
    }
    for (const item of output) {
      const block = asRecord(item);
      const value = block?.type === 'input_text' || block?.type === 'text' ? block.text : item;
      const parsed = parseToolJson(value);
      if (parsed) inspected.push(parsed);
      else if (typeof value === 'string') failed = combineFailures(failed, commandFailure(value));
    }
  }
  for (const record of inspected) {
    if (!record) continue;
    failed = combineFailures(failed, explicitFailure(record));
    failed = combineFailures(failed, explicitFailure(asRecord(record.metadata)));
    spawnedSessionId ??= nonemptyString(record.agent_id) ?? nonemptyString(record.thread_id)
      ?? nonemptyString(record.new_agent_id) ?? nonemptyString(record.receiver_thread_id);
    const receivers = record.receiver_thread_ids;
    if (Array.isArray(receivers) && receivers.length === 1) spawnedSessionId ??= nonemptyString(receivers[0]);
  }
  return { failed, spawnedSessionId };
}

export function mergeToolOutcome(outcomes: Map<string, CodexToolOutcome>, id: string, next: CodexToolOutcome): void {
  const previous = outcomes.get(id);
  outcomes.set(id, {
    failed: combineFailures(previous?.failed ?? null, next.failed),
    spawnedSessionId: previous?.spawnedSessionId ?? next.spawnedSessionId,
  });
}
