import path from 'node:path';

import { realPathInside } from '../platform/paths.js';
import { sha256Hex } from '../state/canonical.js';

import { assertSafeExistingAncestor, safeWriteTarget } from './plan.js';
import { SetupError, type SetupFs, type SetupPaths } from './types.js';

const MAX_SNAPSHOT_CHARS = 4 * 1024 * 1024;

export type SnapshotFileName = 'AGENTS.md' | 'settings.json' | 'install.json';
export type ExpectedSnapshotContents = Partial<Record<SnapshotFileName, string | null>>;

export interface SetupSnapshotFile {
  readonly name: SnapshotFileName;
  readonly path: string;
  readonly existed: boolean;
  readonly hash: string | null;
}

export interface SetupSnapshotMetadata {
  readonly schemaVersion: 1;
  readonly label: string;
  readonly phase:
    'prepared' | 'committed' | 'rolled-back' | 'rollback-conflict' | 'rollback-failed';
  readonly createdAt: string;
  readonly files: readonly SetupSnapshotFile[];
}

export interface SetupTransaction {
  readonly directory: string;
  readonly metadata: SetupSnapshotMetadata;
  /** Restores only files whose current contents match the planned write (or the snapshot). */
  restore(expectedAfter: ExpectedSnapshotContents): Promise<void>;
  commit(): Promise<void>;
}

interface SnapshotEntry extends SetupSnapshotFile {
  readonly contents: string | undefined;
}

const stamp = (now: Date): string => {
  if (Number.isNaN(now.getTime())) {
    throw new SetupError('invalid-input', 'setup clock returned an invalid date');
  }
  return now.toISOString().replace(/[-:.]/g, '');
};

const uniqueDirectory = async (fs: SetupFs, backupsDir: string, base: string): Promise<string> => {
  for (let index = 0; index < 1000; index += 1) {
    const candidate = path.join(backupsDir, index === 0 ? base : `${base}-${String(index)}`);
    if ((await fs.lstat(candidate)) === undefined) return candidate;
  }
  throw new SetupError('io', `${backupsDir}: cannot allocate a transaction directory`, {
    path: backupsDir,
  });
};

const writeSafe = async (
  fs: SetupFs,
  root: string,
  target: string,
  contents: string,
): Promise<void> => {
  const resolved = await safeWriteTarget(fs, root, target);
  try {
    await fs.writeFileAtomic(resolved, contents);
  } catch {
    throw new SetupError('io', `${target}: snapshot write failed`, { path: target });
  }
};

const removeSafe = async (fs: SetupFs, root: string, target: string): Promise<void> => {
  if ((await fs.lstat(target)) === undefined) return;
  const resolved = await safeWriteTarget(fs, root, target);
  try {
    await fs.removeFile(resolved);
  } catch {
    throw new SetupError('io', `${target}: removal failed`, { path: target });
  }
};

const writeMetadata = async (
  fs: SetupFs,
  root: string,
  directory: string,
  metadata: SetupSnapshotMetadata,
): Promise<void> => {
  await writeSafe(
    fs,
    root,
    path.join(directory, 'snapshot.json'),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
};

/**
 * Captures exact copies of the setup-owned files before a multi-file operation. The snapshot is
 * written under `.omd/backups/` so an interrupted or failed update can be restored without
 * relying on the process that performed it.
 */
export const createSetupTransaction = async (
  fs: SetupFs,
  paths: SetupPaths,
  now: Date,
  label: string,
): Promise<SetupTransaction> => {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(label)) {
    throw new SetupError('invalid-input', 'transaction label must be a short lowercase id');
  }
  await assertSafeExistingAncestor(fs, paths.root, paths.backupsDir);
  try {
    await fs.mkdir(paths.backupsDir);
  } catch {
    throw new SetupError('io', `${paths.backupsDir}: cannot create backup directory`, {
      path: paths.backupsDir,
    });
  }
  await realPathInside(paths.root, paths.backupsDir, fs);

  const directory = await uniqueDirectory(fs, paths.backupsDir, `${label}-${stamp(now)}`);
  try {
    await fs.mkdir(directory);
  } catch {
    throw new SetupError('io', `${directory}: cannot create transaction directory`, {
      path: directory,
    });
  }

  const targets = [
    { name: 'AGENTS.md', path: paths.agentsPath },
    { name: 'settings.json', path: paths.settingsPath },
    { name: 'install.json', path: paths.manifestPath },
  ] as const;
  const entries: SnapshotEntry[] = [];
  for (const target of targets) {
    const kind = await fs.lstat(target.path);
    if (kind === 'symlink') {
      throw new SetupError('conflict', `${target.path}: symbolic links are not supported`, {
        path: target.path,
        reason: 'unsafe-path',
      });
    }
    if (kind === 'directory') {
      throw new SetupError('conflict', `${target.path}: expected a file but found a directory`, {
        path: target.path,
        reason: 'directory-target',
      });
    }
    let contents: string | undefined;
    try {
      contents = await fs.readFile(target.path);
    } catch {
      throw new SetupError('io', `${target.path}: snapshot read failed`, {
        path: target.path,
      });
    }
    if (contents !== undefined && contents.length > MAX_SNAPSHOT_CHARS) {
      throw new SetupError('conflict', `${target.path}: file is larger than the snapshot limit`, {
        path: target.path,
        reason: 'unsafe-path',
      });
    }
    if (contents !== undefined) {
      await writeSafe(fs, paths.root, path.join(directory, target.name), contents);
    }
    entries.push({
      name: target.name,
      path: target.path,
      existed: contents !== undefined,
      hash: contents === undefined ? null : sha256Hex(contents),
      contents,
    });
  }

  const metadata: SetupSnapshotMetadata = {
    schemaVersion: 1,
    label,
    phase: 'prepared',
    createdAt: now.toISOString(),
    files: entries.map(({ name, path: targetPath, existed, hash }) => ({
      name,
      path: targetPath,
      existed,
      hash,
    })),
  };
  await writeMetadata(fs, paths.root, directory, metadata);

  const readCurrent = async (entry: SnapshotEntry): Promise<string | null> => {
    const kind = await fs.lstat(entry.path);
    if (kind === 'symlink') {
      throw new SetupError('conflict', `${entry.path}: symbolic links are not supported`, {
        path: entry.path,
        reason: 'unsafe-path',
      });
    }
    if (kind === 'directory') {
      throw new SetupError('conflict', `${entry.path}: expected a file but found a directory`, {
        path: entry.path,
        reason: 'directory-target',
      });
    }
    if (kind === undefined) return null;
    const contents = await fs.readFile(entry.path);
    return contents ?? null;
  };

  const restore = async (expectedAfter: ExpectedSnapshotContents): Promise<void> => {
    const conflicts: string[] = [];
    try {
      // Restore the manifest last: until the other files are back, the old manifest still owns
      // the state the transaction is repairing.
      const order: readonly SnapshotFileName[] = ['settings.json', 'AGENTS.md', 'install.json'];
      for (const name of order) {
        const entry = entries.find((candidate) => candidate.name === name);
        if (entry === undefined) continue;
        const snapshot = entry.contents ?? null;
        const intended = Object.hasOwn(expectedAfter, name)
          ? (expectedAfter[name] ?? null)
          : snapshot;
        const current = await readCurrent(entry);
        if (current === intended) {
          if (entry.existed) {
            await writeSafe(fs, paths.root, entry.path, entry.contents ?? '');
          } else {
            await removeSafe(fs, paths.root, entry.path);
          }
        } else if (current !== snapshot) {
          // A concurrent edit landed after the snapshot and is not our planned write. Preserve
          // it rather than silently rolling user work back.
          conflicts.push(entry.path);
        }
      }
    } catch {
      await writeMetadata(fs, paths.root, directory, {
        ...metadata,
        phase: 'rollback-failed',
      }).catch(() => undefined);
      throw new SetupError(
        'io',
        `${directory}: update rollback failed; restore the snapshot files manually`,
        { path: directory, reason: 'rollback-failed' },
      );
    }
    if (conflicts.length > 0) {
      await writeMetadata(fs, paths.root, directory, {
        ...metadata,
        phase: 'rollback-conflict',
      }).catch(() => undefined);
      throw new SetupError(
        'conflict',
        `${directory}: rollback left concurrent edits untouched; review the snapshot files`,
        { path: directory, reason: 'rollback-failed' },
      );
    }
    await writeMetadata(fs, paths.root, directory, {
      ...metadata,
      phase: 'rolled-back',
    }).catch(() => undefined);
  };

  const commit = async (): Promise<void> => {
    // The data write already succeeded; a metadata marker failure must not turn it into a
    // reported failed update.
    await writeMetadata(fs, paths.root, directory, {
      ...metadata,
      phase: 'committed',
    }).catch(() => undefined);
  };

  return { directory, metadata, restore, commit };
};

export const removeSetupFile = removeSafe;
export const writeSetupSnapshotFile = writeSafe;
