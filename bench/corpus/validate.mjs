import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const corpus = fileURLToPath(new URL('./', import.meta.url));
const tasks = readdirSync(corpus, { withFileTypes: true })
  .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();

function check(workspace, script, expectedPass) {
  const result = spawnSync(process.execPath, [script, workspace], {
    encoding: 'utf8', timeout: 30000, windowsHide: true,
  });
  if (result.error) throw result.error;
  const expectedStatus = expectedPass ? 0 : 1;
  if (result.status !== expectedStatus) {
    throw new Error(`Expected exit ${expectedStatus}, received ${result.status}. ${result.stdout || result.stderr}`);
  }
  const report = JSON.parse(result.stdout);
  const { pass, criteria } = report;
  if (pass !== expectedPass || !Array.isArray(criteria) || criteria.length === 0 ||
      !criteria.every(item => typeof item.id === 'string' && item.id &&
        typeof item.pass === 'boolean' && typeof item.detail === 'string' && item.detail) ||
      new Set(criteria.map(item => item.id)).size !== criteria.length ||
      criteria.every(item => item.pass) !== pass) {
    throw new Error(`Invalid checker report: ${result.stdout}`);
  }
  return criteria.map(item => item.id);
}

if (tasks.length === 0) throw new Error('No corpus tasks found');

let validated = 0;
for (const id of tasks) {
  const directory = join(corpus, id);
  const temporary = mkdtempSync(join(tmpdir(), 'corpus-validation-'));
  try {
    const task = JSON.parse(readFileSync(join(directory, 'task.json'), 'utf8'));
    if (task.id !== id || !Number.isSafeInteger(task.version) || task.version < 1 ||
        ![task.title, task.category, task.prompt].every(value => typeof value === 'string' && value.trim()) ||
        !Number.isSafeInteger(task.timeoutSeconds) || task.timeoutSeconds < 1 || task.checks !== 'check.mjs') {
      throw new Error('Invalid task.json');
    }
    const script = join(directory, task.checks);
    const starter = join(temporary, 'starter');
    const reference = join(temporary, 'reference');
    cpSync(join(directory, 'workspace'), starter, { recursive: true });
    cpSync(join(directory, 'workspace'), reference, { recursive: true });
    cpSync(join(directory, 'hidden', 'solution'), reference, { recursive: true });
    const starterCriteria = check(starter, script, false);
    const referenceCriteria = check(reference, script, true);
    if (JSON.stringify(starterCriteria) !== JSON.stringify(referenceCriteria)) {
      throw new Error('Starter and reference reported different criteria');
    }
    console.log(`${id}: starter FAIL, reference PASS`);
    validated++;
  } catch (error) {
    console.error(`${id}: ${error.message}`);
    process.exitCode = 1;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
console.log(`Validated ${validated}/${tasks.length} tasks.`);
