export type PlanningConformanceErrorCode =
  | 'invalid-input'
  | 'state-invalid'
  | 'approval-missing'
  | 'branch-invalid'
  | 'research-mismatch'
  | 'io';

/** Planning conformance failures never carry plan contents or review findings. */
export class PlanningConformanceError extends Error {
  readonly code: PlanningConformanceErrorCode;
  readonly path: string | undefined;

  constructor(code: PlanningConformanceErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'PlanningConformanceError';
    this.code = code;
    this.path = path;
  }
}
