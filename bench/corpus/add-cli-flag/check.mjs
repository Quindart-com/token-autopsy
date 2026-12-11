import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { grade, protectedFiles, regularFile, runNode } from '../grade.mjs';

grade((workspace, record) => {
  protectedFiles(workspace, record, {
    'example.txt': 'bfc06a4c3fe9c159f958c33680d971d330210d257fe799e2b06c71a16e71ca90',
  });
  const fixtures = mkdtempSync(join(tmpdir(), 'corpus-lines-'));
  try {
    const input = join(fixtures, 'mixed lines.txt');
    const blank = join(fixtures, 'blank.txt');
    const missing = join(fixtures, 'missing.txt');
    writeFileSync(input, '  alder \r\n\t\r\n birch\n  elm\r\n\u00a0cedar\u00a0');
    writeFileSync(blank, ' \r\n\t\n');
    const script = join(workspace, 'lines.mjs');
    const check = (id, cases) => {
      const pass = regularFile(script) && cases.every(([args, status, stdout, stderr]) => {
        const actual = runNode(workspace, [script, ...args], { read: [fixtures], timeout: 1500 });
        return actual.status === status && actual.stdout === stdout && actual.stderr === stderr;
      });
      record(id, pass, pass ? 'All exit codes and output matched.' : 'An invocation differed from the required result.');
    };
    check('default-output', [
      [['example.txt'], 0, 'river\nstone\ncloud\n', ''],
      [[input], 0, 'alder\nbirch\nelm\ncedar\n', ''],
      [[blank], 0, '', ''],
    ]);
    check('count-output', [
      [['--count', input], 0, '4\n', ''],
      [['--count', blank], 0, '0\n', ''],
    ]);
    check('usage-errors', [
      [], ['--count'], ['--unknown', input], [input, '--count'], ['--count', '--unknown'], ['--count', input, blank], [''],
    ].map(args => [args, 2, '', 'Usage: node lines.mjs [--count] <file>\n']));
    check('read-errors', [
      [[missing], 1, '', 'Cannot read file\n'],
      [['--count', missing], 1, '', 'Cannot read file\n'],
    ]);
  } finally {
    rmSync(fixtures, { recursive: true, force: true });
  }
});
