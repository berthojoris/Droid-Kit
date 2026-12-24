import { lstat, mkdir, readFile, realpath, unlink } from 'node:fs/promises';

import { writeFileAtomic } from '../platform/atomic-write.js';

import type { SetupEntryKind, SetupFs } from './types.js';

const errorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const { code } = error;
  return typeof code === 'string' ? code : undefined;
};

const entryKind = (entry: Awaited<ReturnType<typeof lstat>>): SetupEntryKind => {
  if (entry.isSymbolicLink()) return 'symlink';
  if (entry.isFile()) return 'file';
  if (entry.isDirectory()) return 'directory';
  return 'other';
};

export class NodeSetupFs implements SetupFs {
  async readFile(target: string): Promise<string | undefined> {
    try {
      return await readFile(target, 'utf8');
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  async writeFileAtomic(target: string, contents: string): Promise<void> {
    await writeFileAtomic(target, contents);
  }

  async removeFile(target: string): Promise<void> {
    try {
      await unlink(target);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return;
      throw error;
    }
  }

  async mkdir(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true });
  }

  async lstat(target: string): Promise<SetupEntryKind | undefined> {
    try {
      return entryKind(await lstat(target));
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  async realpath(target: string): Promise<string> {
    return realpath(target);
  }
}
