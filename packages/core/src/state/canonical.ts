import { createHash } from 'node:crypto';

import type { Sha256, WorkflowEvent } from '../domain/index.js';

import { JournalError } from './errors.js';

const isJsonObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Deterministic JSON used as hash input: object keys are sorted by code unit at every depth so
 * the digest cannot depend on key insertion order, while arrays keep their order because order
 * carries meaning.
 */
export const canonicalJson = (value: unknown): string => canonicalize(value, '$');

const canonicalize = (value: unknown, path: string): string => {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new JournalError('invalid-input', `${path}: non-finite numbers are not JSON values`);
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    const parts = items.map((item, index) => canonicalize(item, `${path}[${String(index)}]`));
    return `[${parts.join(',')}]`;
  }
  if (isJsonObject(value)) {
    const parts: string[] = [];
    for (const key of Object.keys(value).sort()) {
      const child = value[key];
      // Absent optional fields follow JSON.stringify, which drops undefined object members.
      if (child === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalize(child, `${path}.${key}`)}`);
    }
    return `{${parts.join(',')}}`;
  }
  throw new JournalError(
    'invalid-input',
    `${path}: ${typeof value} is not a JSON value and cannot be canonicalized`,
  );
};

export const sha256Hex = (text: string): Sha256 =>
  createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * The hashed body of an event excludes `prevHash`; including it would make the chain hash depend
 * on itself. Every other envelope field is covered so a rewrite of any field breaks the chain.
 */
export const eventContent = (event: WorkflowEvent): Record<string, unknown> => {
  const content: Record<string, unknown> = { ...event };
  delete content['prevHash'];
  return content;
};

export const eventContentHash = (event: WorkflowEvent): Sha256 =>
  sha256Hex(canonicalJson(eventContent(event)));
