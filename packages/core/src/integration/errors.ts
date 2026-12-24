export type IntegrationErrorCode =
  | 'invalid-input'
  | 'task-missing'
  | 'task-not-reported'
  | 'lease-lost'
  | 'worktree-invalid'
  | 'base-mismatch'
  | 'scope-violation'
  | 'evidence-missing'
  | 'evidence-stale'
  | 'evidence-unsatisfied'
  | 'integration-conflict'
  | 'integration-io'
  | 'validator-failed'
  | 'rollback-failed'
  | 'integration-broken'
  | 'closed'
  | 'aborted';

/** A blocked integration never reports a completed task; callers can retry after recovery. */
export class IntegrationError extends Error {
  readonly code: IntegrationErrorCode;

  constructor(
    code: IntegrationErrorCode,
    message: string,
    options: { readonly cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'IntegrationError';
    this.code = code;
  }
}
