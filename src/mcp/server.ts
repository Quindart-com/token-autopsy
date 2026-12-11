import type { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { asRecord } from '../adapters/harness/discover.ts';
import { renderHtml, renderReport, renderWaste, wasteReport } from '../app/report.ts';
import { buildTaskAutopsy, type LogRoots } from '../app/task.ts';
import { AppTaskReader } from '../app/task-reader.ts';
import { listTasks } from '../app/tasks.ts';
import type { Store } from '../store/store.ts';

const tools = [
  {
    name: 'list_tasks', description: 'List recent tasks with API-equivalent costs, call counts, and harnesses.',
    inputSchema: {
      type: 'object', properties: { limit: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER } },
      additionalProperties: false,
    },
  },
  {
    name: 'task_report', description: 'Show task costs by taxonomy rule, run, harness, model, and call, with coverage gaps.',
    inputSchema: {
      type: 'object', properties: {
        threadId: { type: 'string', minLength: 1 },
        includeChildren: { type: 'boolean' },
        format: { type: 'string', enum: ['markdown', 'json', 'html'] },
      },
      required: ['threadId'], additionalProperties: false,
    },
  },
  {
    name: 'task_waste', description: 'Show waste attributions, known waste cost, and the share of task cost.',
    inputSchema: {
      type: 'object', properties: { threadId: { type: 'string', minLength: 1 } },
      required: ['threadId'], additionalProperties: false,
    },
  },
] as const;

const protocolVersion = '2025-06-18';

class RpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function invalidParams(message: string): never {
  throw new RpcError(-32602, message);
}

function allowedKeys(params: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of Object.keys(params)) if (!keys.includes(key)) invalidParams(`Unexpected parameter ${key}.`);
}

function content(text: string) {
  return { content: [{ type: 'text', text }] };
}

function jsonContent(value: object) {
  return { ...content(JSON.stringify(value)), structuredContent: value };
}

interface ServerOptions extends LogRoots {
  store: Store;
  t3Path?: string;
  input?: Readable;
  output?: Writable;
}

export async function serveMcp({
  store, t3Path, input = process.stdin, output = process.stdout, ...roots
}: ServerOptions): Promise<void> {
  async function callTool(params: unknown) {
    const call = asRecord(params);
    if (call === null) return invalidParams('Expected a tool name and arguments.');
    allowedKeys(call, ['name', 'arguments', '_meta']);
    const { name } = call;
    const tool = tools.find(tool => tool.name === name);
    if (!tool) return invalidParams('Unknown tool name.');
    const args = call.arguments === undefined ? {} : asRecord(call.arguments);
    if (args === null) return invalidParams('Tool arguments must be an object.');
    allowedKeys(args, Object.keys(tool.inputSchema.properties));

    const { limit, threadId, includeChildren, format } = args;
    if (name === 'list_tasks') {
      if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0)) {
        return invalidParams('limit must be a non-negative integer.');
      }
    } else if (typeof threadId !== 'string' || !threadId.trim()) {
      return invalidParams('threadId must be a non-empty string.');
    }
    if (includeChildren !== undefined && typeof includeChildren !== 'boolean') {
      return invalidParams('includeChildren must be a boolean.');
    }
    if (format !== undefined && format !== 'markdown' && format !== 'json' && format !== 'html') {
      return invalidParams('format must be markdown, json, or html.');
    }

    try {
      const t3 = new AppTaskReader(t3Path);
      try {
        if (name === 'list_tasks') {
          return jsonContent(await listTasks({ store, t3, ...roots, ...(limit === undefined ? {} : { limit: limit as number }) }));
        }
        const report = await buildTaskAutopsy({
          store, t3, ...roots, threadId: threadId as string,
          ...(includeChildren === undefined ? {} : { includeChildren }),
        });
        if (name === 'task_waste') return content(renderWaste(wasteReport(report)));
        if (format === 'json') return jsonContent(report);
        return content(format === 'html' ? renderHtml(report) : renderReport(report, true));
      } finally {
        t3.close();
      }
    } catch (error) {
      return { ...content(error instanceof Error ? error.message : String(error)), isError: true };
    }
  }

  async function dispatch(method: string, params: unknown): Promise<unknown> {
    const record = params === undefined ? {} : asRecord(params);
    switch (method) {
      case 'initialize': {
        const init = asRecord(params);
        const client = asRecord(init?.clientInfo);
        if (typeof init?.protocolVersion !== 'string' || !asRecord(init.capabilities) ||
          typeof client?.name !== 'string' || typeof client.version !== 'string') {
          return invalidParams('Expected protocolVersion, capabilities, and clientInfo.');
        }
        return { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'token-autopsy', version: '0.0.0' } };
      }
      case 'notifications/initialized':
      case 'ping':
        if (!record) return invalidParams('Expected an object.');
        allowedKeys(record, ['_meta']);
        return {};
      case 'tools/list':
        if (!record) return invalidParams('Expected an object.');
        allowedKeys(record, ['cursor', '_meta']);
        if (record.cursor !== undefined) return invalidParams('No pagination cursor was issued.');
        return { tools };
      case 'tools/call':
        return callTool(params);
      default:
        throw new RpcError(-32601, `Unknown method ${method}.`);
    }
  }

  type Id = number | string | null;
  async function reply(payload: object): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      output.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n', error => error ? reject(error) : resolve());
    });
  }
  const fail = (id: Id, code: number, message: string) => reply({ id, error: { code, message } });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        await fail(null, -32700, 'Parse error.');
        continue;
      }
      const request = asRecord(value);
      const id = request?.id;
      if (request?.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
        (id !== undefined && id !== null && typeof id !== 'string' && typeof id !== 'number')) {
        await fail(null, -32600, 'Invalid request.');
        continue;
      }
      try {
        const result = await dispatch(request.method, request.params);
        if (id !== undefined) await reply({ id, result });
      } catch (error) {
        if (id !== undefined) {
          if (error instanceof RpcError) await fail(id, error.code, error.message);
          else await fail(id, -32603, 'Internal error.');
        }
      }
    }
  } finally {
    lines.close();
  }
}
