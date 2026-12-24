import { canonicalJson, sha256Hex } from '../state/canonical.js';

import {
  HOOK_INPUT_LIMIT_BYTES,
  HookInputError,
  hookInputSchema,
  type HookInput,
} from './types.js';

export const hookInputSizeBytes = (raw: string | Uint8Array): number =>
  typeof raw === 'string' ? Buffer.byteLength(raw, 'utf8') : raw.byteLength;

const decodeUtf8 = (raw: Uint8Array): string => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    throw new HookInputError('invalid-json', 'hook input is not valid UTF-8');
  }
};

const describeIssues = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.map(String).join('.');
      return `${path.length === 0 ? '$' : path}: ${issue.code}`;
    })
    .join(', ');

/**
 * Parses the host payload with a hard byte cap. Diagnostics contain paths and issue codes only,
 * never prompt text, tool arguments or transcript content.
 */
export const parseHookInput = (raw: string | Uint8Array): HookInput => {
  const size = hookInputSizeBytes(raw);
  if (size > HOOK_INPUT_LIMIT_BYTES) {
    throw new HookInputError(
      'input-too-large',
      `hook input exceeds ${String(HOOK_INPUT_LIMIT_BYTES)} bytes`,
    );
  }

  const text = typeof raw === 'string' ? raw : decodeUtf8(raw);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HookInputError('invalid-json', 'hook input is not valid JSON');
  }

  const parsed = hookInputSchema.safeParse(value);
  if (!parsed.success) {
    throw new HookInputError(
      'invalid-input',
      `hook input does not match a supported event: ${describeIssues(parsed.error.issues)}`,
    );
  }
  return parsed.data;
};

/**
 * Deterministic identity for one host delivery. A replay of the same payload must not consume a
 * second continuation attempt; including the full validated payload keeps unrelated turns apart.
 */
export const hookEventId = (input: HookInput): string => sha256Hex(canonicalJson(input));
