import { readFile } from 'node:fs/promises';

import type { ZodType, infer as Infer } from 'zod';

import { OperatorError } from '../operator.js';

const INPUT_LIMIT = 1_048_576;

export interface WorkflowArgs {
  readonly positionals: readonly string[];
  readonly get: (name: string) => string | undefined;
  readonly need: (name: string) => string;
  readonly has: (name: string) => boolean;
}

/** Strict flag parser: an unknown or repeated flag is an error, never ignored. */
export const parseWorkflowArgs = (
  args: readonly string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[] = [],
): WorkflowArgs => {
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  const positionals: string[] = [];
  const allowedValues = new Set(['--project', ...valueFlags]);
  const allowedBooleans = new Set(['--json', ...booleanFlags]);
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? '';
    if (!argument.startsWith('--')) {
      positionals.push(argument);
      continue;
    }
    if (values.has(argument) || booleans.has(argument)) {
      throw new OperatorError('invalid-input', `duplicate flag ${argument}`);
    }
    if (allowedBooleans.has(argument)) {
      booleans.add(argument);
      continue;
    }
    if (!allowedValues.has(argument)) {
      throw new OperatorError('invalid-input', `unknown flag ${argument}`);
    }
    const value = args[index + 1];
    if (value === undefined || value.length === 0 || value.startsWith('--')) {
      throw new OperatorError('invalid-input', `missing value for ${argument}`);
    }
    values.set(argument, value);
    index += 1;
  }
  if (positionals.length > 0) {
    throw new OperatorError('invalid-input', `unexpected argument ${positionals[0] ?? ''}`);
  }
  return {
    positionals,
    get: (name) => values.get(name),
    need: (name) => {
      const value = values.get(name);
      if (value === undefined) throw new OperatorError('invalid-input', `missing ${name}`);
      return value;
    },
    has: (name) => booleans.has(name),
  };
};

/** Validates external data and names every bad field, so a model can correct its input. */
export const parseWith = <S extends ZodType>(schema: S, raw: unknown, label: string): Infer<S> => {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const details = parsed.error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
  throw new OperatorError('invalid-input', `${label} is invalid: ${details}`);
};

const readStdin = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > INPUT_LIMIT) throw new OperatorError('invalid-input', 'input exceeds one MiB');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
};

/** Reads JSON from a file, or from stdin when the source is `-`. */
export const readJsonInput = async (source: string): Promise<unknown> => {
  let text: string;
  try {
    text = source === '-' ? await readStdin() : await readFile(source, 'utf8');
  } catch (error) {
    if (error instanceof OperatorError) throw error;
    throw new OperatorError('invalid-input', `input file cannot be read: ${source}`);
  }
  if (Buffer.byteLength(text, 'utf8') > INPUT_LIMIT) {
    throw new OperatorError('invalid-input', 'input exceeds one MiB');
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
  } catch {
    throw new OperatorError('invalid-input', 'input is not valid JSON');
  }
};
