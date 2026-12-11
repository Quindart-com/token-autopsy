import { createHash } from 'node:crypto';

export function nonemptyString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

export function hashSpawnPrompt(value: unknown): string | null {
  return typeof value === 'string'
    ? createHash('sha256').update(value.trim().replace(/\s+/g, ' ')).digest('hex')
    : null;
}
