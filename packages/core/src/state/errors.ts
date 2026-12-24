/** Stable failure classes for journal and snapshot storage. */
export type JournalErrorCode =
  | 'invalid-input'
  | 'revision-mismatch'
  | 'duplicate-event'
  | 'corrupt-journal'
  | 'snapshot-mismatch'
  | 'io';

export interface JournalErrorDetails {
  readonly path?: string | undefined;
  readonly line?: number | undefined;
  readonly revision?: number | undefined;
  readonly eventId?: string | undefined;
}

/**
 * Base error for the state layer. Messages never carry journal or snapshot contents: a corrupt
 * payload can hold user data, so callers receive a position instead of the offending bytes.
 */
export class JournalError extends Error {
  readonly code: JournalErrorCode;
  readonly path: string | undefined;
  readonly line: number | undefined;
  readonly revision: number | undefined;
  readonly eventId: string | undefined;

  constructor(code: JournalErrorCode, message: string, details: JournalErrorDetails = {}) {
    super(message);
    this.name = 'JournalError';
    this.code = code;
    this.path = details.path;
    this.line = details.line;
    this.revision = details.revision;
    this.eventId = details.eventId;
  }
}

/** Raised when `expectedRevision` does not match the journal head; nothing was written. */
export class RevisionMismatchError extends JournalError {
  readonly expectedRevision: number;
  readonly actualRevision: number;
  /**
   * `revision` means the caller's expectation disagreed with this handle; `external-change` means
   * the file itself moved underneath the handle, so the handle has to be reopened.
   */
  readonly reason: 'revision' | 'external-change';

  constructor(
    path: string,
    expectedRevision: number,
    actualRevision: number,
    reason: 'revision' | 'external-change' = 'revision',
  ) {
    super(
      'revision-mismatch',
      reason === 'revision'
        ? `${path}: append expected revision ${String(expectedRevision)} but the journal is at revision ${String(actualRevision)}`
        : `${path}: the journal file changed outside this handle since it was opened; reopen to reconcile before appending`,
      { path, revision: actualRevision },
    );
    this.name = 'RevisionMismatchError';
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
    this.reason = reason;
  }
}

/** Raised when an event id already exists in the journal; nothing was written. */
export class DuplicateEventError extends JournalError {
  constructor(path: string, eventId: string | undefined, line?: number) {
    super('duplicate-event', `${path}: event id is already present in the journal`, {
      path,
      eventId,
      line,
    });
    this.name = 'DuplicateEventError';
  }
}

export type JournalCorruptionReason =
  'invalid-json' | 'invalid-event' | 'revision-sequence' | 'hash-chain' | 'run-id-mismatch';

/**
 * Raised when corruption cannot be isolated to the final line. The file is left untouched so the
 * operator can inspect and recover it explicitly rather than losing evidence to an automatic fix.
 */
export class CorruptJournalError extends JournalError {
  readonly reason: JournalCorruptionReason;

  constructor(path: string, line: number, reason: JournalCorruptionReason) {
    super('corrupt-journal', `${path}: line ${String(line)} failed ${reason}`, { path, line });
    this.name = 'CorruptJournalError';
    this.reason = reason;
  }
}

export type SnapshotMismatchReason = 'missing' | 'malformed' | 'run' | 'revision' | 'hash';

export class SnapshotMismatchError extends JournalError {
  readonly reason: SnapshotMismatchReason;

  constructor(path: string, reason: SnapshotMismatchReason, detail?: string) {
    super(
      'snapshot-mismatch',
      `${path}: snapshot ${reason}${detail === undefined ? '' : ` (${detail})`}`,
      { path },
    );
    this.name = 'SnapshotMismatchError';
    this.reason = reason;
  }
}

export class JournalIoError extends JournalError {
  constructor(path: string, action: string, cause: unknown) {
    super('io', `${path}: ${action} failed`, { path });
    this.name = 'JournalIoError';
    this.cause = cause;
  }
}
