export type ResearchErrorCode = 'invalid-input' | 'state-invalid' | 'record-exists' | 'io';

/** Research failures are stable and never echo source text or repository facts. */
export class ResearchError extends Error {
  readonly code: ResearchErrorCode;
  readonly path: string | undefined;

  constructor(code: ResearchErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'ResearchError';
    this.code = code;
    this.path = path;
  }
}
