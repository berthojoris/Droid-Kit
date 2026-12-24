import type { DirectorySyncOutcome, JournalFs } from './fs-port.js';

export interface AtomicWriteOptions {
  readonly fs: JournalFs;
  readonly path: string;
  readonly directory: string;
  readonly contents: string;
  readonly newTempId: () => string;
}

/**
 * Temp file, fsync, rename, directory fsync. The rename is the commit point: a crash before it
 * leaves the previous file intact and, at worst, a stray temp file that is unlinked here.
 */
export const writeFileAtomic = async (
  options: AtomicWriteOptions,
): Promise<DirectorySyncOutcome> => {
  const tempPath = `${options.path}.${options.newTempId()}.tmp`;
  try {
    await options.fs.writeFile(tempPath, options.contents, { sync: true });
    await options.fs.rename(tempPath, options.path);
  } catch (error) {
    await options.fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }
  return options.fs.syncDirectory(options.directory);
};
