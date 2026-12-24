export type PerformanceErrorCode =
  | 'invalid-input'
  | 'artifact-failed'
  | 'probe-failed'
  | 'invalid-sample'
  | 'environment-mismatch'
  | 'aborted'
  | 'deadline-exceeded';

export class PerformanceError extends Error {
  readonly code: PerformanceErrorCode;

  constructor(code: PerformanceErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'PerformanceError';
    this.code = code;
  }
}
