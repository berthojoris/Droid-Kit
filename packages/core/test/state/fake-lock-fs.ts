import type { DirectorySyncOutcome, LockFileStat, LockFs } from '../../src/index.js';

export const lockExistsError = (path: string): Error => {
  const error = new Error(`EEXIST: file already exists, ${path}`) as Error & { code: string };
  error.code = 'EEXIST';
  return error;
};

/**
 * In-memory lock filesystem. `createExclusive` reserves the name and writes the payload in one
 * synchronous step, so a concurrent acquirer either sees the finished record or `EEXIST`, never
 * the empty file a real `wx` open would leave between creation and write.
 */
export class FakeLockFs implements LockFs {
  readonly files = new Map<string, string>();
  readonly directories = new Set<string>();
  readonly createdExclusively: string[] = [];
  readonly renames: { readonly from: string; readonly to: string }[] = [];
  readonly unlinked: string[] = [];
  readonly syncedFiles: string[] = [];
  readonly syncedDirectories: string[] = [];
  createFailure: Error | undefined = undefined;
  readFailure: Error | undefined = undefined;
  writeFailure: Error | undefined = undefined;
  renameFailure: Error | undefined = undefined;

  mkdir(directory: string): Promise<void> {
    this.directories.add(directory);
    return Promise.resolve();
  }

  readFile(path: string): Promise<string | undefined> {
    if (this.readFailure !== undefined) return Promise.reject(this.readFailure);
    return Promise.resolve(this.files.get(path));
  }

  createExclusive(path: string, contents: string): Promise<void> {
    if (this.createFailure !== undefined) return Promise.reject(this.createFailure);
    if (this.files.has(path) || this.directories.has(path)) {
      return Promise.reject(lockExistsError(path));
    }
    this.files.set(path, contents);
    this.createdExclusively.push(path);
    this.syncedFiles.push(path);
    return Promise.resolve();
  }

  writeFile(path: string, contents: string): Promise<void> {
    if (this.writeFailure !== undefined) return Promise.reject(this.writeFailure);
    this.files.set(path, contents);
    this.syncedFiles.push(path);
    return Promise.resolve();
  }

  rename(from: string, to: string): Promise<void> {
    if (this.renameFailure !== undefined) return Promise.reject(this.renameFailure);
    const contents = this.files.get(from);
    if (contents === undefined) {
      const error = new Error(`ENOENT: no such file, ${from}`) as Error & { code: string };
      error.code = 'ENOENT';
      return Promise.reject(error);
    }
    this.files.delete(from);
    this.files.set(to, contents);
    this.renames.push({ from, to });
    return Promise.resolve();
  }

  unlink(path: string): Promise<boolean> {
    if (!this.files.delete(path)) return Promise.resolve(false);
    this.unlinked.push(path);
    return Promise.resolve(true);
  }

  stat(path: string): Promise<LockFileStat | undefined> {
    const contents = this.files.get(path);
    if (contents !== undefined) {
      return Promise.resolve({ size: Buffer.byteLength(contents, 'utf8'), kind: 'file' });
    }
    if (this.directories.has(path)) return Promise.resolve({ size: 0, kind: 'directory' });
    return Promise.resolve(undefined);
  }

  syncDirectory(directory: string): Promise<DirectorySyncOutcome> {
    this.syncedDirectories.push(directory);
    return Promise.resolve('synced');
  }
}

export interface MutableClock {
  now(): Date;
  set(iso: string): void;
}

export const mutableClock = (iso: string): MutableClock => {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    set: (next: string) => {
      current = new Date(next);
    },
  };
};
