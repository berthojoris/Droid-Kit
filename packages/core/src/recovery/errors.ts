export type RecoveryErrorCode = 'invalid-input' | 'state-invalid' | 'io' | 'not-owner';

/** Recovery failures are sanitized: no run files, prompts, worker output or raw fs errors. */
export class RecoveryError extends Error {
  readonly code: RecoveryErrorCode;

  constructor(
    code: RecoveryErrorCode,
    message: string,
    options: { readonly cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'RecoveryError';
    this.code = code;
  }
}
