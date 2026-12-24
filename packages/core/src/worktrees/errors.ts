export type WorktreeErrorCode =
  | 'invalid-input'
  | 'worktree-exists'
  | 'worktree-missing'
  | 'state-invalid'
  | 'dirty-base'
  | 'dirty-worktree'
  | 'base-mismatch'
  | 'stale-result'
  | 'path-escape'
  | 'scope-violation'
  | 'git-conflict'
  | 'io';

/** Stable failure raised by the worktree boundary; callers never parse message text. */
export class WorktreeError extends Error {
  readonly code: WorktreeErrorCode;

  constructor(code: WorktreeErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'WorktreeError';
    this.code = code;
  }
}

export const isWorktreeError = (value: unknown): value is WorktreeError =>
  value instanceof WorktreeError;
