import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const count = args[0] === '--count';
const files = count ? args.slice(1) : args;
const [file] = files;
if (files.length !== 1 || !file || file.startsWith('--')) {
  console.error('Usage: node lines.mjs [--count] <file>');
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
process.stdout.write(count ? `${lines.length}\n` : lines.map(line => `${line}\n`).join(''));
