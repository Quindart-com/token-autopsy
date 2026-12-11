import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceDiff } from '../../src/bench/diff.ts';

const file = (text: string) => ({ type: 'file' as const, data: Buffer.from(text) });

test('unified diff handles additions, deletions, context, and missing final newlines', () => {
  const before = new Map([['edited.txt', file('same\r\nold\r\nend')], ['removed.txt', file('gone\n')], ['untouched.txt', file('same')]]);
  const after = new Map([['edited.txt', file('same\r\nnew\r\nend')], ['added.txt', file('new')], ['untouched.txt', file('same')]]);
  assert.equal(workspaceDiff(before, after), [
    '--- /dev/null\n+++ b/added.txt\n@@ -0,0 +1,1 @@\n+new\n\\ No newline at end of file\n',
    '--- a/edited.txt\n+++ b/edited.txt\n@@ -1,3 +1,3 @@\n same\r\n-old\r\n+new\r\n end\n\\ No newline at end of file\n',
    '--- a/removed.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-gone\n',
  ].join(''));
});
