/** Stable failure classes for the evidence registry. */
export type EvidenceRegistryErrorCode =
  | 'invalid-input'
  | 'artifact-missing'
  | 'artifact-mismatch'
  | 'artifact-outside-root'
  | 'duplicate-artifact'
  | 'artifact-list-mismatch'
  | 'record-exists'
  | 'record-missing'
  | 'record-malformed'
  | 'record-tampered'
  | 'stale-source'
  | 'self-approval'
  | 'invalid-verdict'
  | 'io';

/** Evidence errors never include artifact bytes, file contents or reviewer tokens. */
export class EvidenceRegistryError extends Error {
  readonly code: EvidenceRegistryErrorCode;

  constructor(code: EvidenceRegistryErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'EvidenceRegistryError';
    this.code = code;
  }
}

export const isEvidenceRegistryError = (value: unknown): value is EvidenceRegistryError =>
  value instanceof EvidenceRegistryError;
