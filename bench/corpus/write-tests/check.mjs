import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grade, protectedFiles, regularFile, runNode } from '../grade.mjs';

const tests = 'shipping.test.mjs';
const module = 'shipping.mjs';
const mutants = [
  ['free-shipping-boundary', 'subtotalCents >= 5000', 'subtotalCents > 5000'],
  ['expedited-on-free-order', 'expedited ? 1200 : 0', 'expedited && standard > 0 ? 1200 : 0'],
  ['negative-subtotal', ' || subtotalCents < 0', ''],
];

grade((workspace, record) => {
  protectedFiles(workspace, record, {
    'shipping.mjs': '8da6ab8d27ae141a23dfc75b4b9d31ea8c0c6249cbbec551be195dce8885fea2',
  });
  const submitted = join(workspace, tests);
  if (!regularFile(submitted)) {
    for (const id of ['original-passes', ...mutants.map(([id]) => id)]) record(id, false, 'Missing shipping.test.mjs.');
    return;
  }

  const original = readFileSync(new URL('./workspace/shipping.mjs', import.meta.url), 'utf8');
  const trial = mkdtempSync(join(tmpdir(), 'corpus-shipping-'));
  try {
    const run = source => {
      writeFileSync(join(trial, module), source);
      return runNode(trial, ['--test', '--experimental-test-isolation=none', '--test-reporter=tap', tests], { timeout: 15000 });
    };
    copyFileSync(submitted, join(trial, tests));
    const baseline = run(original);
    const passes = baseline.status === 0 && /^# pass [1-9][0-9]*\s*$/m.test(baseline.stdout);
    record('original-passes', passes, passes ? 'Submitted tests passed against the original.' : 'Expected at least one passing test and a successful exit.');

    for (const [id, before, after] of mutants) {
      if (original.split(before).length !== 2) throw new Error(`Invalid mutation target for ${id}`);
      const result = run(original.replace(before, after));
      const killed = passes && result.status === 1 &&
        /^\s+failureType: 'testCodeFailure'\s+.*\n(?:.*\n)*?\s+code: 'ERR_ASSERTION'\s*$/m.test(result.stdout);
      record(id, killed, killed ? 'An assertion failed against this variant.' : 'Expected an assertion failure against this variant.');
    }
  } finally {
    rmSync(trial, { recursive: true, force: true });
  }
});
