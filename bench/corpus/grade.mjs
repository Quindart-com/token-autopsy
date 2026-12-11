import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function grade(check) {
  const criteria = [];
  const record = (id, pass, detail) => criteria.push({ id, pass, detail });
  try {
    if (process.argv.length !== 3) throw new Error('Expected one workspace directory');
    const workspace = realpathSync(resolve(process.argv[2]));
    if (!statSync(workspace).isDirectory()) throw new Error('Expected a directory');
    check(workspace, record);
    const pass = criteria.every(criterion => criterion.pass);
    console.log(JSON.stringify({ pass, criteria }));
    process.exitCode = pass ? 0 : 1;
  } catch (error) {
    record('checker-error', false, error.message);
    console.log(JSON.stringify({ pass: false, criteria }));
    process.exitCode = 2;
  }
}

export function regularFile(path) {
  return existsSync(path) && lstatSync(path).isFile();
}

export function protectedFiles(workspace, record, hashes) {
  const changed = Object.entries(hashes).filter(([name, expected]) => {
    const path = join(workspace, name);
    return !regularFile(path) || createHash('sha256').update(readFileSync(path)).digest('hex') !== expected;
  }).map(([name]) => name);
  record('protected-files', changed.length === 0,
    changed.length ? `Missing or modified: ${changed.join(', ')}` : 'Protected files match the starter.');
}

// Process limits only guard against hangs; they include Node startup, which varies widely between
// machines, so they are generous. Speed requirements are measured inside the process (budgetMs).
export function runNode(directory, args, { input, timeout = 10000, read = [] } = {}) {
  // Temp folders are symlinks on some systems (e.g. /var -> /private/var). Grant both the path as
  // given and its resolved form, and run from the resolved workspace.
  const workspace = realpathSync(directory);
  read = [...new Set([directory, ...read, ...read.map(path => realpathSync(path))])];
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_V8_COVERAGE;
  delete env.FORCE_COLOR;
  const result = spawnSync(process.execPath, [
    '--permission', `--allow-fs-read=${workspace}`,
    ...read.map(path => `--allow-fs-read=${path}`), ...args,
  ], { cwd: workspace, input, timeout, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (result.error && !['ETIMEDOUT', 'ENOBUFS'].includes(result.error.code)) throw result.error;
  return result;
}

const callModule = `
  import { readFileSync } from 'node:fs';
  import { isDeepStrictEqual } from 'node:util';
  const { exportName, inputs, errorMessage, arrayContract, budgetMs } = JSON.parse(readFileSync(0, 'utf8'));
  const module = await import(process.argv[1]);
  const fn = module[exportName];
  if (typeof fn !== 'function') throw new Error('Missing function export');
  const results = inputs.map(args => {
    const original = arrayContract ? [...args[0]] : undefined;
    try {
      const started = performance.now();
      const value = fn(...args);
      if (budgetMs != null && performance.now() - started > budgetMs) return { overBudget: true };
      if (arrayContract && (!Array.isArray(value) || value === args[0] ||
          !isDeepStrictEqual(args[0], original))) return { arrayContract: false };
      return typeof value === 'undefined' ? { undefined: true } : { value };
    } catch (error) {
      const outcome = { throws: error?.constructor === RangeError ? 'RangeError'
        : error?.constructor === TypeError ? 'TypeError' : 'Other' };
      if (errorMessage) outcome.message = error?.message;
      return outcome;
    }
  });
  console.log(JSON.stringify(results));
`;

export function functionCases(workspace, record, id, entry, exportName, cases, {
  errorMessage, arrayContract, timeout, budgetMs,
} = {}) {
  const path = join(workspace, entry);
  if (!regularFile(path)) {
    record(id, false, `Missing module: ${entry}.`);
    return;
  }
  const result = runNode(workspace, ['--input-type=module', '--eval', callModule, pathToFileURL(path).href], {
    timeout,
    input: JSON.stringify({ exportName, errorMessage, arrayContract, budgetMs, inputs: cases.map(([args]) => args) }),
  });
  if (result.status !== 0) {
    record(id, false, result.error?.code === 'ETIMEDOUT' ? 'Exceeded the time limit.' : 'Module execution failed.');
    return;
  }
  let actual;
  try {
    actual = JSON.parse(result.stdout);
  } catch {
    record(id, false, 'Module produced unexpected output.');
    return;
  }
  if (Array.isArray(actual) && actual.some(outcome => outcome?.overBudget)) {
    record(id, false, `Exceeded the time limit of ${budgetMs} ms.`);
    return;
  }
  const pass = isDeepStrictEqual(actual, cases.map(([, expected]) => expected));
  record(id, pass, pass ? `All ${cases.length} cases matched.` : 'At least one case differed from the expected result.');
}
