/** Result of asking the platform to flush a directory entry; some platforms refuse the call. */
export type DirectorySyncOutcome = 'synced' | 'unsupported';

export type JournalFileKind = 'file' | 'directory' | 'other';

export interface JournalFileStat {
  readonly size: number;
  readonly kind: JournalFileKind;
}

export interface JournalFileHandle {
  /** Appends to the end of the file; never truncates existing content. */
  write(data: string): Promise<void>;
  /** Flushes the handle to stable storage. */
  sync(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Minimal filesystem surface the journal needs. Values are UTF-8 text because every artefact is
 * JSON, and `readFile` reports a missing file as `undefined` so callers do not have to catch
 * platform-specific `ENOENT` shapes.
 */
export interface JournalFs {
  mkdir(directory: string): Promise<void>;
  readFile(path: string): Promise<string | undefined>;
  writeFile(path: string, contents: string, options: { readonly sync: boolean }): Promise<void>;
  openAppend(path: string): Promise<JournalFileHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  stat(path: string): Promise<JournalFileStat | undefined>;
  readdir(directory: string): Promise<readonly string[]>;
  syncDirectory(directory: string): Promise<DirectorySyncOutcome>;
}
