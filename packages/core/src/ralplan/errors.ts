export type RalplanErrorCode =
  | 'invalid-input'
  | 'invalid-transition'
  | 'stale-receipt'
  | 'reviewer-mismatch'
  | 'self-approval'
  | 'state-invalid'
  | 'record-exists'
  | 'io';

/** Ralplan failures never include plan bodies, findings or reviewer notes. */
export class RalplanError extends Error {
  readonly code: RalplanErrorCode;
  readonly path: string | undefined;

  constructor(code: RalplanErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'RalplanError';
    this.code = code;
    this.path = path;
  }
}
