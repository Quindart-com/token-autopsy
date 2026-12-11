import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const [file] = args;
if (args.length !== 1 || !file || file.startsWith('--')) {
  console.error('Usage: node lines.mjs <file>');
  process.exit(2);
}

let contents;
try {
  contents = readFileSync(file, 'utf8');
} catch {
  console.error('Cannot read file');
  process.exit(1);
}

const lines = contents.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
process.stdout.write(lines.map(line => `${line}\n`).join(''));
