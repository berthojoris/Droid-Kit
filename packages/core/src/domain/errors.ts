export type DomainErrorCode =
  | 'invalid-input'
  | 'unsupported-schema-version'
  | 'dependency-cycle'
  | 'missing-dependency'
  | 'receipt-mismatch';

/** Error raised when a document or payload crosses a domain boundary without validating. */
export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}

export class UnsupportedSchemaVersionError extends DomainError {
  readonly receivedVersion: unknown;

  constructor(receivedVersion: unknown) {
    super(
      'unsupported-schema-version',
      `unsupported schema version: ${String(receivedVersion)}; this build reads version 1 and migrates version 0`,
    );
    this.name = 'UnsupportedSchemaVersionError';
    this.receivedVersion = receivedVersion;
  }
}

export class DependencyCycleError extends DomainError {
  /** Task IDs along the detected cycle, in traversal order. */
  readonly cycle: readonly string[];

  constructor(cycle: readonly string[]) {
    super('dependency-cycle', `task dependency cycle detected: ${cycle.join(' -> ')}`);
    this.name = 'DependencyCycleError';
    this.cycle = cycle;
  }
}

export class MissingDependencyError extends DomainError {
  readonly taskId: string;
  readonly dependencyId: string;

  constructor(taskId: string, dependencyId: string) {
    super('missing-dependency', `task "${taskId}" depends on unknown task "${dependencyId}"`);
    this.name = 'MissingDependencyError';
    this.taskId = taskId;
    this.dependencyId = dependencyId;
  }
}

export class ReceiptMismatchError extends DomainError {
  constructor(message: string) {
    super('receipt-mismatch', message);
    this.name = 'ReceiptMismatchError';
  }
}
