export type PlatformErrorCode =
  | 'invalid-path'
  | 'relative-path'
  | 'path-escape'
  | 'symlink-escape'
  | 'realpath-failed'
  | 'atomic-write-failed'
  | 'invalid-process-options'
  | 'process-spawn-failed'
  | 'process-stdin-closed';

/** Failure raised by a platform port; `code` is stable so callers can branch without parsing text. */
export class PlatformError extends Error {
  readonly code: PlatformErrorCode;

  constructor(code: PlatformErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'PlatformError';
    this.code = code;
  }
}

export const isPlatformError = (value: unknown): value is PlatformError =>
  value instanceof PlatformError;
