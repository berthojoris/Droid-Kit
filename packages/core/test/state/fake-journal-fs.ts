import { basename, dirname } from 'node:path';

import type {
  DirectorySyncOutcome,
  JournalFileHandle,
  JournalFileStat,
  JournalFs,
} from '../../src/index.js';

export interface FakeAppendFailure {
  /** Bytes of the line that reach the file before the simulated crash. */
  readonly bytesBeforeFailure: number;
  readonly error: Error;
}

/**
 * In-memory filesystem that records flush calls and can tear a single append. Paths are opaque
 * strings, so the same keys the journal builds are the keys the test inspects.
 */
export class FakeJournalFs implements JournalFs {
  readonly files = new Map<string, string>();
  readonly directories = new Set<string>();
  readonly syncedFiles: string[] = [];
  readonly syncedDirectories: string[] = [];
  readonly renames: { readonly from: string; readonly to: string }[] = [];
  readonly unlinked: string[] = [];
  appendFailure: FakeAppendFailure | undefined = undefined;
  writeFailure: Error | undefined = undefined;

  mkdir(directory: string): Promise<void> {
    this.directories.add(directory);
    return Promise.resolve();
  }

  readFile(path: string): Promise<string | undefined> {
    return Promise.resolve(this.files.get(path));
  }

  writeFile(path: string, contents: string, options: { readonly sync: boolean }): Promise<void> {
    if (this.writeFailure !== undefined) return Promise.reject(this.writeFailure);
    this.files.set(path, contents);
    if (options.sync) this.syncedFiles.push(path);
    return Promise.resolve();
  }

  openAppend(path: string): Promise<JournalFileHandle> {
    const failure = this.appendFailure;
    this.appendFailure = undefined;
    const handle: JournalFileHandle = {
      write: (data: string): Promise<void> => {
        const prefix = failure === undefined ? data : data.slice(0, failure.bytesBeforeFailure);
        this.files.set(path, `${this.files.get(path) ?? ''}${prefix}`);
        return failure === undefined ? Promise.resolve() : Promise.reject(failure.error);
      },
      sync: (): Promise<void> => {
        this.syncedFiles.push(path);
        return Promise.resolve();
      },
      close: (): Promise<void> => Promise.resolve(),
    };
    return Promise.resolve(handle);
  }

  rename(from: string, to: string): Promise<void> {
    const contents = this.files.get(from);
    if (contents === undefined) {
      return Promise.reject(new Error(`fake fs: cannot rename missing ${from}`));
    }
    this.files.delete(from);
    this.files.set(to, contents);
    this.renames.push({ from, to });
    return Promise.resolve();
  }

  unlink(path: string): Promise<void> {
    if (!this.files.delete(path)) {
      return Promise.reject(new Error(`fake fs: cannot unlink missing ${path}`));
    }
    this.unlinked.push(path);
    return Promise.resolve();
  }

  stat(path: string): Promise<JournalFileStat | undefined> {
    const contents = this.files.get(path);
    if (contents !== undefined) {
      return Promise.resolve({ size: Buffer.byteLength(contents, 'utf8'), kind: 'file' });
    }
    if (this.directories.has(path)) return Promise.resolve({ size: 0, kind: 'directory' });
    return Promise.resolve(undefined);
  }

  readdir(directory: string): Promise<readonly string[]> {
    const files = [...this.files.keys()]
      .filter((path) => dirname(path) === directory)
      .map((path) => basename(path));
    const nested = [...this.directories]
      .filter((path) => dirname(path) === directory)
      .map((path) => basename(path));
    return Promise.resolve([...files, ...nested]);
  }

  syncDirectory(directory: string): Promise<DirectorySyncOutcome> {
    this.syncedDirectories.push(directory);
    return Promise.resolve('synced');
  }
}
