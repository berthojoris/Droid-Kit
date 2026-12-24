export type GoalErrorCode =
  | 'invalid-input'
  | 'goal-exists'
  | 'goal-missing'
  | 'state-invalid'
  | 'stale-evidence'
  | 'approval-missing'
  | 'gate-blocked'
  | 'io';

/**
 * Goal failures never carry task contents, evidence notes or reviewer identities. A blocked
 * completion carries only short, caller-safe gate reasons.
 */
export class GoalError extends Error {
  readonly code: GoalErrorCode;
  readonly path: string | undefined;
  readonly blockers: readonly string[];

  constructor(
    code: GoalErrorCode,
    message: string,
    options: { readonly path?: string; readonly blockers?: readonly string[] } = {},
  ) {
    super(message);
    this.name = 'GoalError';
    this.code = code;
    this.path = options.path;
    this.blockers = options.blockers ?? [];
  }
}
