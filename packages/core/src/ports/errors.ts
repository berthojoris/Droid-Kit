/** Stable failure classes shared by engine, state, validator, Git and notification ports. */
export type PortErrorCode =
  | 'invalid-input'
  | 'aborted'
  | 'unknown-session'
  | 'state-conflict'
  | 'capability-unavailable'
  | 'git-conflict'
  | 'notification-disabled'
  | 'io';

export class PortError extends Error {
  readonly code: PortErrorCode;

  constructor(code: PortErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'PortError';
    this.code = code;
  }
}

export const isPortError = (value: unknown): value is PortError => value instanceof PortError;
