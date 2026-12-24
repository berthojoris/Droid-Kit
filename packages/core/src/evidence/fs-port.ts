export interface EvidenceFileHandle {
  write(data: Uint8Array): Promise<unknown>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Minimal filesystem contract for immutable records and artifact reads. `writeExclusive` must
 * never truncate or replace an existing path; returning false is an idempotency signal, not an
 * overwrite permission.
 */
export interface EvidenceFs {
  mkdir(directory: string): Promise<void>;
  readFile(path: string): Promise<Uint8Array | undefined>;
  writeExclusive(path: string, contents: string): Promise<boolean>;
}
