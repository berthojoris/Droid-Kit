export type AnalysisErrorCode = 'invalid-input' | 'state-invalid' | 'record-exists' | 'io';

/** Analysis failures are stable and never echo source excerpts or repository content. */
export class AnalysisError extends Error {
  readonly code: AnalysisErrorCode;
  readonly path: string | undefined;

  constructor(code: AnalysisErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'AnalysisError';
    this.code = code;
    this.path = path;
  }
}
