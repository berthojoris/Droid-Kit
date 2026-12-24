export type MissionErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'ambiguous'
  | 'state-invalid'
  | 'blocked'
  | 'busy'
  | 'cancelled'
  | 'io';

export interface MissionErrorOptions {
  readonly candidates?: readonly string[];
}

/** Messages are stable and never carry prompt or transcript text. */
export class MissionError extends Error {
  readonly code: MissionErrorCode;
  readonly candidates: readonly string[] | undefined;

  constructor(
    code: MissionErrorCode,
    message: string,
    cause?: unknown,
    options: MissionErrorOptions = {},
  ) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'MissionError';
    this.code = code;
    this.candidates = options.candidates;
  }
}
