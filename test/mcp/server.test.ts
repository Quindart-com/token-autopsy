import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { appFixture } from '../fixtures/t3/app-fixture.ts';

test('MCP stdio serves the handshake, tools, report formats and JSON-RPC errors', { timeout: 15_000 }, async t => {
  const fixture = appFixture(t);
  const processHandle = spawn(process.execPath, [
    '--no-warnings', fileURLToPath(new URL('../../src/cli.ts', import.meta.url)),
    'mcp', '--store', fixture.storePath, '--t3-db', fixture.t3Path,
    '--claude-root', fixture.claudeRoot, '--codex-root', fixture.codexRoot,
  ], { stdio: 'pipe' });
  const done = once(processHandle, 'close');
  const reader = createInterface({ input: processHandle.stdout, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  let stderr = '';
  processHandle.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  t.after(async () => {
    processHandle.kill();
    reader.close();
    await done;
  });
  let nextId = 0;
  const send = (message: object) => processHandle.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  async function receive() {
    const line = await lines.next();
    assert.equal(line.done, false, stderr);
    return JSON.parse(line.value!);
  }
  async function request(method: string, params?: object) {
    const id = ++nextId;
    send({ id, method, params });
    const response = await receive();
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.id, id);
    return response;
  }
  function call(name: string, args?: object) {
    return request('tools/call', { name, arguments: args });
  }

  const init = await request('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1.0' },
  });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'token-autopsy');
  send({ method: 'notifications/initialized' });
  assert.deepEqual((await request('ping')).result, {});
  const listed = (await request('tools/list')).result.tools;
  assert.deepEqual(listed.map((tool: { name: string }) => tool.name), ['list_tasks', 'task_report', 'task_waste']);

  const list = (await call('list_tasks', { limit: 1 })).result;
  assert.deepEqual(JSON.parse(list.content[0].text), list.structuredContent);
  assert.equal(list.structuredContent.tasks[0].id, 'main');

  const markdown = (await call('task_report', { threadId: 'main' })).result;
  assert.equal(markdown.content.length, 1);
  assert.match(markdown.content[0].text, /^# Synthetic &lt;report&gt;/);
  assert.match(markdown.content[0].text, /\| C-BASE \| exact \|/);
  const json = (await call('task_report', { threadId: 'main', format: 'json', includeChildren: false })).result;
  assert.deepEqual(JSON.parse(json.content[0].text), json.structuredContent);
  assert.deepEqual(json.structuredContent.children, []);
  const html = (await call('task_report', { threadId: 'main', format: 'html' })).result;
  assert.equal(html.content.length, 1);
  const document = html.content[0].text;
  assert.match(document, /^<!doctype html>[\s\S]*<\/html>$/);
  assert.equal(document.match(/<!doctype html>/gi).length, 1);
  assert.match(document, /<style>[\s\S]*prefers-color-scheme/);
  assert.match(document, /Taxonomy rules[\s\S]*C-BASE[\s\S]*Share of total[\s\S]*Run 1|Taxonomy rules[\s\S]*Share of total[\s\S]*C-BASE[\s\S]*Run 1/);
  assert.match(document, /<li>W-SYSPROMPT +exact +unknown tokens +unknown/);
  assert.match(document, /Coverage gaps/);
  assert.doesNotMatch(document, /<script|\b(?:src|href)=|Synthetic <report>/i);
  assert.match((await call('task_waste', { threadId: 'main' })).result.content[0].text, /known waste/);

  assert.equal((await request('unknown')).error.code, -32601);
  assert.equal((await call('task_report', { threadId: 'main', format: 'xml' })).error.code, -32602);
  assert.equal((await call('list_tasks', { limit: -5 })).error.code, -32602);
  assert.equal((await call('task_report', { threadId: 'missing' })).result.isError, true);
  send({ method: 3, id: 1 });
  assert.equal((await receive()).error.code, -32600);
  processHandle.stdin.write('{bad json}\n');
  assert.equal((await receive()).error.code, -32700);
  processHandle.stdin.end();
  assert.deepEqual(await done, [0, null]);
});
