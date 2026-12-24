import { open, mkdir, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';

import type {
  DirectorySyncOutcome,
  JournalFileHandle,
  JournalFileStat,
  JournalFs,
} from './fs-port.js';

/**
 * Codes a directory flush can fail with on platforms that cannot fsync a directory handle.
 * Windows returns EPERM/EINVAL from `fsync` on a directory; the rename already made the file
 * visible, so this is a durability hint rather than a failed write.
 */
const UNSUPPORTED_DIRECTORY_SYNC_CODES = new Set([
  'EPERM',
  'EACCES',
  'EISDIR',
  'EINVAL',
  'EBADF',
  'ENOSYS',
  'ENOTSUP',
  'EOPNOTSUPP',
]);

const readErrorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null) return undefined;
  if (!('code' in error)) return undefined;
  const { code } = error;
  return typeof code === 'string' ? code : undefined;
};

const isUnsupportedDirectorySync = (error: unknown): boolean => {
  const code = readErrorCode(error);
  return code !== undefined && UNSUPPORTED_DIRECTORY_SYNC_CODES.has(code);
};

const tryOpenDirectory = async (directory: string): Promise<FileHandle | undefined> => {
  try {
    return await open(directory, 'r');
  } catch (error) {
    if (isUnsupportedDirectorySync(error)) return undefined;
    throw error;
  }
};

export class NodeJournalFs implements JournalFs {
  async mkdir(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true });
  }

  async readFile(path: string): Promise<string | undefined> {
    try {
      return await readFile(path, 'utf8');
    } catch (error) {
      if (readErrorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  async writeFile(
    path: string,
    contents: string,
    options: { readonly sync: boolean },
  ): Promise<void> {
    const handle = await open(path, 'w');
    try {
      await handle.writeFile(contents, 'utf8');
      if (options.sync) await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async openAppend(path: string): Promise<JournalFileHandle> {
    const handle = await open(path, 'a');
    return {
      write: async (data: string): Promise<void> => {
        await handle.write(data, null, 'utf8');
      },
      sync: async (): Promise<void> => {
        await handle.sync();
      },
      close: async (): Promise<void> => {
        await handle.close();
      },
    };
  }

  async rename(from: string, to: string): Promise<void> {
    await rename(from, to);
  }

  async unlink(path: string): Promise<void> {
    await unlink(path);
  }

  async stat(path: string): Promise<JournalFileStat | undefined> {
    try {
      const info = await stat(path);
      return {
        size: info.size,
        kind: info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other',
      };
    } catch (error) {
      if (readErrorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  async readdir(directory: string): Promise<readonly string[]> {
    return readdir(directory);
  }

  async syncDirectory(directory: string): Promise<DirectorySyncOutcome> {
    const handle = await tryOpenDirectory(directory);
    if (handle === undefined) return 'unsupported';
    try {
      await handle.sync();
      return 'synced';
    } catch (error) {
      if (isUnsupportedDirectorySync(error)) return 'unsupported';
      throw error;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }
}
