export type AutopilotErrorCode =
  'invalid-input' | 'busy' | 'aborted' | 'prerequisite' | 'phase-failed' | 'io';

/** Autopilot failures carry no phase transcript, prompt or artifact contents. */
export class AutopilotError extends Error {
  readonly code: AutopilotErrorCode;
  readonly blockers: readonly string[];

  constructor(
    code: AutopilotErrorCode,
    message: string,
    options: { readonly cause?: unknown; readonly blockers?: readonly string[] } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AutopilotError';
    this.code = code;
    this.blockers = options.blockers ?? [];
  }
}
