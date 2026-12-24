import { randomBytes } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

import { PlatformError } from './errors.js';
import { hostPathFlavor, type PathFlavor } from './paths.js';

export interface AtomicFileHandle {
  write(data: Uint8Array): Promise<unknown>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** Minimal fs surface used by `writeFileAtomic`, injectable so failure paths are testable. */
export interface AtomicWriteFs {
  open(target: string, flags: 'wx' | 'r'): Promise<AtomicFileHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(target: string): Promise<void>;
}

export const nodeAtomicWriteFs: AtomicWriteFs = {
  open: (target, flags) => open(target, flags),
  rename: (from, to) => rename(from, to),
  unlink: (target) => unlink(target),
};

export interface AtomicWriteOptions {
  readonly fs?: AtomicWriteFs;
  /** Suffix generator for the temp file name; injectable for deterministic tests. */
  readonly randomSuffix?: () => string;
  /** Directory fsync gives rename durability on POSIX; set false only for tests. */
  readonly syncDirectory?: boolean;
  /** Cancellation is checked before the final rename; a committed write is already atomic. */
  readonly signal?: AbortSignal;
}

/**
 * Errno values returned when a directory cannot be opened for fsync. Windows rejects directory
 * handles outright, and some filesystems do not support fsync on directories, so these are
 * non-fatal: the rename itself already completed atomically.
 */
const TOLERATED_DIR_SYNC_ERRORS = new Set([
  'EPERM',
  'EACCES',
  'ENOTSUP',
  'EOPNOTSUPP',
  'EISDIR',
  'EBADF',
  'EINVAL',
  'ENOSYS',
]);

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string') return code;
  }
  return undefined;
};

const pathApi = (flavor: PathFlavor): typeof path.posix =>
  flavor === 'win32' ? path.win32 : path.posix;

const syncDirectory = async (fs: AtomicWriteFs, directory: string): Promise<void> => {
  let handle: AtomicFileHandle | undefined;
  try {
    handle = await fs.open(directory, 'r');
    await handle.sync();
  } catch (error) {
    if (!TOLERATED_DIR_SYNC_ERRORS.has(errorCode(error) ?? '')) throw error;
  } finally {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
  }
};

const safeUnlink = async (fs: AtomicWriteFs, target: string): Promise<void> => {
  await fs.unlink(target).catch(() => undefined);
};

/**
 * Writes `data` to `target` through a sibling temp file: open exclusive, write, fsync, rename
 * over the target, then fsync the parent directory. The original file is only replaced by the
 * final atomic rename, so a failure at any earlier step leaves it byte-identical.
 */
export const writeFileAtomic = async (
  target: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> => {
  const flavor = hostPathFlavor(target);
  if (flavor === null) {
    throw new PlatformError(
      'relative-path',
      `atomic write target must be an absolute path: ${JSON.stringify(target)}`,
    );
  }

  options.signal?.throwIfAborted();
  const fs = options.fs ?? nodeAtomicWriteFs;
  const api = pathApi(flavor);
  const directory = api.dirname(target);
  const suffix = (options.randomSuffix ?? (() => randomBytes(6).toString('hex')))();
  const tempPath = api.join(directory, `.${api.basename(target)}.${suffix}.tmp`);
  const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;

  let handle: AtomicFileHandle | undefined;
  let tempExists = false;
  try {
    options.signal?.throwIfAborted();
    handle = await fs.open(tempPath, 'wx');
    tempExists = true;
    await handle.write(bytes);
    await handle.sync();
    await handle.close();
    handle = undefined;

    options.signal?.throwIfAborted();
    await fs.rename(tempPath, target);
    tempExists = false;

    if (options.syncDirectory !== false) {
      await syncDirectory(fs, directory);
    }
  } catch (cause) {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    if (tempExists) {
      await safeUnlink(fs, tempPath);
    }
    if (cause instanceof PlatformError) throw cause;
    throw new PlatformError(
      'atomic-write-failed',
      `atomic write to ${JSON.stringify(target)} failed: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      cause,
    );
  }
};
