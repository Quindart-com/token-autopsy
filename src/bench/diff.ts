import { readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';

interface Entry {
  type: 'file' | 'symlink' | 'special';
  data: Buffer;
}

export async function snapshotWorkspace(root: string): Promise<Map<string, Entry>> {
  const entries = new Map<string, Entry>();
  async function visit(path: string, prefix: string): Promise<void> {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const relative = `${prefix}${entry.name}`;
      const file = join(path, entry.name);
      if (entry.isDirectory()) await visit(file, `${relative}/`);
      else if (entry.isFile()) entries.set(relative, { type: 'file', data: await readFile(file) });
      else if (entry.isSymbolicLink()) entries.set(relative, { type: 'symlink', data: await readlink(file, { encoding: 'buffer' }) });
      else entries.set(relative, { type: 'special', data: Buffer.alloc(0) });
    }
  }
  await visit(root, '');
  return entries;
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function lines(entry: Entry | undefined): string[] | null {
  if (entry === undefined) return [];
  if (entry.type !== 'file' || entry.data.includes(0)) return null;
  try {
    return utf8.decode(entry.data).match(/[^\n]*\n|[^\n]+$/g) ?? [];
  } catch {
    return null;
  }
}

function diffPath(prefix: string, path: string, entry: Entry | undefined): string {
  if (entry === undefined) return '/dev/null';
  const name = `${prefix}/${path}`;
  return /[\x00-\x20"\\\x7f]/.test(name) ? JSON.stringify(name) : name;
}

function diffLine(prefix: string, line: string): string {
  return line.endsWith('\n') ? `${prefix}${line}` : `${prefix}${line}\n\\ No newline at end of file\n`;
}

export function workspaceDiff(before: Map<string, Entry>, after: Map<string, Entry>): string {
  const chunks: string[] = [];
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const original = before.get(path);
    const current = after.get(path);
    if (original && current && original.type === current.type && original.data.equals(current.data)) continue;
    const a = diffPath('a', path, original);
    const b = diffPath('b', path, current);
    const oldLines = lines(original);
    const newLines = lines(current);
    if (oldLines === null || newLines === null) {
      chunks.push(`Files ${a} and ${b} differ (binary or non-regular file)\n`);
      continue;
    }
    chunks.push(`--- ${a}\n+++ ${b}\n`);
    if (oldLines.length === 0 && newLines.length === 0) continue;

    let first = 0;
    while (first < Math.min(oldLines.length, newLines.length) && oldLines[first] === newLines[first]) first++;
    let suffix = 0;
    while (suffix < Math.min(oldLines.length, newLines.length) - first &&
      oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
    const start = Math.max(0, first - 3);
    const contextAfter = Math.min(suffix, 3);
    const oldEnd = oldLines.length - suffix;
    const newEnd = newLines.length - suffix;
    const oldCount = oldEnd + contextAfter - start;
    const newCount = newEnd + contextAfter - start;
    chunks.push(`@@ -${oldCount === 0 ? start : start + 1},${oldCount} +${newCount === 0 ? start : start + 1},${newCount} @@\n`);
    for (const line of oldLines.slice(start, first)) chunks.push(diffLine(' ', line));
    for (const line of oldLines.slice(first, oldEnd)) chunks.push(diffLine('-', line));
    for (const line of newLines.slice(first, newEnd)) chunks.push(diffLine('+', line));
    for (const line of oldLines.slice(oldEnd, oldEnd + contextAfter)) chunks.push(diffLine(' ', line));
  }
  return chunks.join('');
}
