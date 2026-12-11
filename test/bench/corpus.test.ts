import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('corpus rejects all six starters and accepts all six reference solutions', { timeout: 90_000 }, () => {
  const validator = fileURLToPath(new URL('../../bench/corpus/validate.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [validator], {
    encoding: 'utf8', timeout: 85_000, windowsHide: true,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /^Validated 6\/6 tasks\.$/m);
});
