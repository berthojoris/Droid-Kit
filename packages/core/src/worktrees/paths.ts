import path from 'node:path';

import { assertPathInside, isAbsoluteHostPath } from '../platform/paths.js';

import { WorktreeError } from './errors.js';
import { worktreeIdSchema } from './types.js';

export interface WorktreeArtifacts {
  readonly directory: string;
  readonly recordPath: string;
  readonly checkoutPath: string;
}

const requireAbsolute = (value: string, role: string): string => {
  if (!isAbsoluteHostPath(value)) {
    throw new WorktreeError('invalid-input', `${role} must be an absolute path`);
  }
  return path.normalize(value);
};

const requireId = (value: string): string => {
  const parsed = worktreeIdSchema.safeParse(value);
  if (!parsed.success) throw new WorktreeError('invalid-input', 'worktree id is not valid');
  return parsed.data;
};

export const worktreeArtifacts = (root: string, worktreeId: string): WorktreeArtifacts => {
  const normalizedRoot = requireAbsolute(root, 'worktree root');
  const id = requireId(worktreeId);
  const directory = path.join(normalizedRoot, id);
  const recordPath = path.join(directory, 'worktree.json');
  const checkoutPath = path.join(directory, 'repo');
  assertPathInside(normalizedRoot, directory);
  assertPathInside(normalizedRoot, recordPath);
  assertPathInside(normalizedRoot, checkoutPath);
  return { directory, recordPath, checkoutPath };
};
