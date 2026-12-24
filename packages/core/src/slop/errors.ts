export type SlopErrorCode =
  'invalid-input' | 'aborted' | 'workspace-unavailable' | 'deadline-exceeded';

/** Messages are stable; adapter text may remain in `cause` and must not be logged raw. */
export class SlopError extends Error {
  readonly code: SlopErrorCode;

  constructor(code: SlopErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SlopError';
    this.code = code;
  }
}
