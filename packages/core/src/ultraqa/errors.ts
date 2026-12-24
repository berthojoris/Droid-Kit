export type UltraQaErrorCode = 'invalid-input';

/** A malformed request or adapter invariant; validation outcomes are returned, not thrown. */
export class UltraQaError extends Error {
  readonly code: UltraQaErrorCode;

  constructor(code: UltraQaErrorCode, message: string, options: { readonly cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'UltraQaError';
    this.code = code;
  }
}
