export type ReviewErrorCode =
  | 'invalid-input'
  | 'aborted'
  | 'source-unavailable'
  | 'source-changed'
  | 'deadline-exceeded'
  | 'invalid-lane'
  | 'independent-review-unavailable';

/** Review failures are stable and never echo lane output, findings or source contents. */
export class ReviewError extends Error {
  readonly code: ReviewErrorCode;

  constructor(code: ReviewErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'ReviewError';
    this.code = code;
  }
}
