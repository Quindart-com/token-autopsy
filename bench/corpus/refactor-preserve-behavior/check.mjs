import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { functionCases, grade, protectedFiles, regularFile, runNode } from '../grade.mjs';

const entry = 'billing.mjs';
const names = ['formatInvoice', 'formatRefund'];

function sharesFormatter(workspace) {
  const path = join(workspace, entry);
  if (!regularFile(path) ||
      !/\bfunction\s+formatMoney\s*\(\s*cents\s*\)/.test(readFileSync(path, 'utf8'))) return false;
  const inspect = `
    const module = await import(process.argv[1]);
    const wrappers = ['formatInvoice', 'formatRefund'].map(name =>
      Function.prototype.toString.call(module[name]));
    console.log(JSON.stringify(wrappers));
  `;
  const result = runNode(workspace, ['--input-type=module', '--eval', inspect, pathToFileURL(path).href]);
  if (result.status !== 0) return false;
  let wrappers;
  try {
    wrappers = JSON.parse(result.stdout);
  } catch {
    return false;
  }
  return Array.isArray(wrappers) && wrappers.length === names.length && wrappers.every((source, index) => {
    if (typeof source !== 'string') return false;
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    const signature = new RegExp(`^function\\s+${names[index]}\\s*\\(\\s*customer\\s*,\\s*cents\\s*\\)\\s*\\{`);
    const match = signature.exec(code);
    if (!match) return false;
    const body = code.slice(match[0].length);
    const uses = body.match(/\bcents\b/g);
    return uses?.length === 1 && /\bformatMoney\s*\(\s*cents\s*\)/.test(body);
  });
}

grade((workspace, record) => {
  protectedFiles(workspace, record, {
    'billing.test.mjs': '99a207777aae4cc477894541f6646c123b5b6d1a398d4fec5215afa7c616535d',
  });
  const amounts = [
    ['Nora', 1230, '$12.30'], [' ACME  ', 5, '$0.05'], ['', 0, '$0.00'],
    [12, 101, '$1.01'], ['Café', Number.MAX_SAFE_INTEGER, '$90071992547409.91'],
  ];
  const invalid = [-1, 0.5, '10', null, Number.MAX_SAFE_INTEGER + 1];
  for (const [index, kind] of ['Invoice', 'Refund'].entries()) {
    functionCases(workspace, record, kind.toLowerCase() + '-behavior', entry, names[index], [
      ...amounts.map(([customer, cents, amount]) => [[customer, cents], { value: `${kind} for ${customer}: ${amount}` }]),
      ...invalid.map(cents => [['Nora', cents], { throws: 'RangeError', message: 'Expected nonnegative integer cents' }]),
    ], { errorMessage: true });
  }
  const shared = sharesFormatter(workspace);
  record('shared-formatting', shared, shared ? 'Both wrappers delegate to formatMoney.' : 'Expected both wrappers to delegate amount handling to formatMoney.');
});
