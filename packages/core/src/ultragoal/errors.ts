export type UltragoalErrorCode =
  | 'invalid-input'
  | 'goal-missing'
  | 'busy'
  | 'aborted'
  | 'iteration-limit'
  | 'gate-blocked'
  | 'state-invalid'
  | 'io';

/** Loop failures carry no prompts, model output, source paths or raw provider errors. */
export class UltragoalError extends Error {
  readonly code: UltragoalErrorCode;
  readonly blockers: readonly string[];

  constructor(
    code: UltragoalErrorCode,
    message: string,
    options: { readonly cause?: unknown; readonly blockers?: readonly string[] } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'UltragoalError';
    this.code = code;
    this.blockers = options.blockers ?? [];
  }
}
