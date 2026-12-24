export type PlanErrorCode =
  'invalid-input' | 'invalid-transition' | 'source-invalid' | 'state-invalid' | 'io';

/** Plan failures are stable and never echo briefs, source files or plan content. */
export class PlanError extends Error {
  readonly code: PlanErrorCode;
  readonly path: string | undefined;

  constructor(code: PlanErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'PlanError';
    this.code = code;
    this.path = path;
  }
}
