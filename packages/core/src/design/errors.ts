import type { DesignValidationIssue } from './types.js';

export type DesignErrorCode = 'invalid-input';

export interface DesignErrorOptions {
  readonly issues?: readonly DesignValidationIssue[];
  readonly cause?: unknown;
}

export class DesignError extends Error {
  readonly code: DesignErrorCode;
  readonly issues: readonly DesignValidationIssue[];

  constructor(code: DesignErrorCode, message: string, options: DesignErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'DesignError';
    this.code = code;
    this.issues = options.issues ?? [];
  }
}
