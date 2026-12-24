export type WorkerErrorCode =
  | 'invalid-input'
  | 'unknown-worker'
  | 'not-owner'
  | 'lane-rejected'
  | 'launch-failed'
  | 'stale-worker'
  | 'runtime-closed'
  | 'mailbox-full'
  | 'duplicate-message'
  | 'unknown-message'
  | 'state-invalid';

/** Worker failures carry ids, codes and short reasons; prompts and transport payloads stay out. */
export class WorkerError extends Error {
  readonly code: WorkerErrorCode;
  readonly workerId: string | undefined;

  constructor(
    code: WorkerErrorCode,
    message: string,
    options: { readonly workerId?: string; readonly cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'WorkerError';
    this.code = code;
    this.workerId = options.workerId;
  }
}
