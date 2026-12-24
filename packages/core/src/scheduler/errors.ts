export type SchedulerErrorCode =
  | 'invalid-input'
  | 'state-invalid'
  | 'task-missing'
  | 'not-ready'
  | 'lease-invalid'
  | 'budget-exhausted';

/** Scheduler failures carry only task-safe ids, codes and short reasons. */
export class SchedulerError extends Error {
  readonly code: SchedulerErrorCode;
  readonly taskId: string | undefined;
  readonly reason: string | undefined;

  constructor(
    code: SchedulerErrorCode,
    message: string,
    options: { readonly taskId?: string; readonly reason?: string; readonly cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'SchedulerError';
    this.code = code;
    this.taskId = options.taskId;
    this.reason = options.reason;
  }
}

export const isSchedulerError = (value: unknown): value is SchedulerError =>
  value instanceof SchedulerError;
