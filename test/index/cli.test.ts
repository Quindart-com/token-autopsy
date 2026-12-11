import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeBenchmark } from './fixtures.ts';

const cliPath = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const cli = (...args: string[]) => spawnSync(process.execPath, ['--no-warnings', cliPath, 'index', ...args], { encoding: 'utf8' });

test('index build writes immutable snapshots and appends one history line per new snapshot', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'token-autopsy-index-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const bench = join(dir, 'benchmark');
  const otherBench = join(dir, 'other benchmark');
  await Promise.all([writeBenchmark(bench), writeBenchmark(otherBench)]);
  const out = join(dir, 'snapshot.json');
  const history = join(dir, 'history.jsonl');
  await writeFile(history, '{"prior":true}');

  const build = cli('build', bench, otherBench, '--out', out, '--history', history);
  assert.equal(build.status, 0, build.stderr);
  assert.match(build.stdout, /Ranked[\s\S]*Success rate[\s\S]*balanced[\s\S]*Partial coverage[\s\S]*limited/);
  const saved = await readFile(out, 'utf8');
  const snapshot = JSON.parse(saved);
  assert.equal(snapshot.groups[0].ranked[0].tasks[0].attempts, 3);
  const show = cli('show', out);
  assert.equal(show.status, 0, show.stderr);
  assert.equal(show.stdout, build.stdout);
  const json = cli('show', out, '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), snapshot);

  const duplicate = cli('build', bench, '--out', out, '--history', history);
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /Snapshot already exists/);
  assert.equal(await readFile(out, 'utf8'), saved);
  const second = cli('build', bench, '--out', join(dir, 'snapshot-2.json'), '--history', history);
  assert.equal(second.status, 0, second.stderr);
  const lines = (await readFile(history, 'utf8')).split('\n');
  assert.equal(lines.pop(), '');
  assert.deepEqual(lines.map(line => JSON.parse(line)), [{ prior: true }, snapshot, snapshot]);
});

test('history failures leave the snapshot path available for retry', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'token-autopsy-index-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const bench = join(dir, 'benchmark');
  const out = join(dir, 'snapshot.json');
  await writeBenchmark(bench);
  const failed = cli('build', bench, '--out', out, '--history', join(dir, 'missing', 'history.jsonl'));
  assert.equal(failed.status, 1);
  await assert.rejects(readFile(out), { code: 'ENOENT' });
  const retry = cli('build', bench, '--out', out);
  assert.equal(retry.status, 0, retry.stderr);
});
