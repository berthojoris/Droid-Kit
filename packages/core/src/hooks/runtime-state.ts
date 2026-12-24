import { isAbsolute, join, resolve } from 'node:path';

import { sha256Hex } from '../state/canonical.js';

import { HookInputError } from './types.js';

export const HOOK_STATE_DIRECTORY = '.omd/hooks/sessions' as const;

/**
 * Resolves the per-session hook state file without putting a host-provided value in the path.
 * The session id is hashed, so a slash, drive prefix or traversal sequence cannot escape.
 */
export const hookSessionStatePath = (projectRoot: string, sessionId: string): string => {
  if (!isAbsolute(projectRoot)) {
    throw new HookInputError('invalid-input', 'hook project root must be an absolute path');
  }
  if (sessionId.length === 0 || sessionId.length > 256) {
    throw new HookInputError('invalid-input', 'hook session id has an invalid length');
  }
  const root = resolve(projectRoot);
  return join(root, '.omd', 'hooks', 'sessions', `${sha256Hex(sessionId)}.json`);
};
