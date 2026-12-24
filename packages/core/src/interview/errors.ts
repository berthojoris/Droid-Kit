export type InterviewErrorCode =
  'invalid-input' | 'invalid-transition' | 'parent-mismatch' | 'not-ready' | 'state-invalid' | 'io';

/** Interview failures are stable and never include the user's brief, answers or file contents. */
export class InterviewError extends Error {
  readonly code: InterviewErrorCode;
  readonly path: string | undefined;

  constructor(code: InterviewErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'InterviewError';
    this.code = code;
    this.path = path;
  }
}
