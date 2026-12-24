import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  nodeAtomicWriteFs,
  PlatformError,
  writeFileAtomic,
  type AtomicFileHandle,
  type AtomicWriteFs,
} from '../../src/platform/index.js';

const errnoError = (code: string, message = `${code}: synthetic failure`): Error =>
  Object.assign(new Error(message), { code });

const temporaryEntries = async (directory: string): Promise<readonly string[]> =>
  (await readdir(directory)).filter((entry) => entry.endsWith('.tmp')).sort();

describe('writeFileAtomic', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'omd atomic '));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('writes a new file and fsyncs it', async () => {
    const target = path.join(workspace, 'new file.txt');
    await writeFileAtomic(target, 'hello ✓', { randomSuffix: () => 'fixed' });

    expect(await readFile(target, 'utf8')).toBe('hello ✓');
    expect(await temporaryEntries(workspace)).toEqual([]);
  });

  it('replaces an existing file atomically and leaves no temp file', async () => {
    const target = path.join(workspace, 'existing.txt');
    await writeFile(target, 'original');
    await writeFileAtomic(target, new Uint8Array([104, 105]));

    expect(await readFile(target, 'utf8')).toBe('hi');
    expect(await temporaryEntries(workspace)).toEqual([]);
  });

  it('writes into a directory whose name contains spaces and Unicode', async () => {
    const directory = path.join(workspace, 'spaced ünïcode');
    await mkdir(directory);
    const target = path.join(directory, 'файл ✓.txt');
    await writeFileAtomic(target, 'ok');
    expect(await readFile(target, 'utf8')).toBe('ok');
  });

  it('writes through the exclusive-create flag in the same directory', async () => {
    const seen: Array<{ target: string; flags: string }> = [];
    const fs: AtomicWriteFs = {
      open: (target, flags) => {
        seen.push({ target, flags });
        return nodeAtomicWriteFs.open(target, flags);
      },
      rename: (from, to) => nodeAtomicWriteFs.rename(from, to),
      unlink: (target) => nodeAtomicWriteFs.unlink(target),
    };

    const target = path.join(workspace, 'guarded.txt');
    await writeFileAtomic(target, 'data', { fs, randomSuffix: () => 'suffix' });

    expect(seen.filter((entry) => entry.flags === 'wx')).toEqual([
      { target: path.join(workspace, '.guarded.txt.suffix.tmp'), flags: 'wx' },
    ]);
    expect(await readFile(target, 'utf8')).toBe('data');
  });

  it('leaves the original intact and removes the temp file when rename fails', async () => {
    const target = path.join(workspace, 'keep.txt');
    await writeFile(target, 'original');
    const unlinked: string[] = [];
    const fs: AtomicWriteFs = {
      open: (file, flags) => nodeAtomicWriteFs.open(file, flags),
      rename: () => Promise.reject(errnoError('EPERM')),
      unlink: (file) => {
        unlinked.push(file);
        return nodeAtomicWriteFs.unlink(file);
      },
    };

    await expect(writeFileAtomic(target, 'replacement', { fs })).rejects.toMatchObject({
      name: 'PlatformError',
      code: 'atomic-write-failed',
    });

    expect(await readFile(target, 'utf8')).toBe('original');
    expect(unlinked).toHaveLength(1);
    expect(await temporaryEntries(workspace)).toEqual([]);
  });

  it('leaves the original intact when the write itself fails', async () => {
    const target = path.join(workspace, 'keep-write.txt');
    await writeFile(target, 'original');
    const fs: AtomicWriteFs = {
      open: async (file, flags): Promise<AtomicFileHandle> => {
        const handle = await nodeAtomicWriteFs.open(file, flags);
        return {
          write: () => Promise.reject(errnoError('ENOSPC')),
          sync: () => handle.sync(),
          close: () => handle.close(),
        };
      },
      rename: (from, to) => nodeAtomicWriteFs.rename(from, to),
      unlink: (file) => nodeAtomicWriteFs.unlink(file),
    };

    await expect(writeFileAtomic(target, 'replacement', { fs })).rejects.toMatchObject({
      code: 'atomic-write-failed',
    });

    expect(await readFile(target, 'utf8')).toBe('original');
    expect(await temporaryEntries(workspace)).toEqual([]);
  });

  it('keeps the target untouched when the rename target is a directory', async () => {
    const target = path.join(workspace, 'occupied');
    await mkdir(target);
    await writeFile(path.join(target, 'child.txt'), 'child');

    await expect(writeFileAtomic(target, 'replacement')).rejects.toBeInstanceOf(PlatformError);
    expect((await stat(target)).isDirectory()).toBe(true);
    expect(await temporaryEntries(workspace)).toEqual([]);
  });

  it('tolerates a directory fsync that the platform refuses', async () => {
    const target = path.join(workspace, 'tolerant.txt');
    const fs: AtomicWriteFs = {
      open: (file, flags) => {
        if (flags === 'r') return Promise.reject(errnoError('EPERM'));
        return nodeAtomicWriteFs.open(file, flags);
      },
      rename: (from, to) => nodeAtomicWriteFs.rename(from, to),
      unlink: (file) => nodeAtomicWriteFs.unlink(file),
    };

    await expect(writeFileAtomic(target, 'written', { fs })).resolves.toBeUndefined();
    expect(await readFile(target, 'utf8')).toBe('written');
  });

  it('propagates a directory fsync failure that is not a tolerance code', async () => {
    const target = path.join(workspace, 'strict.txt');
    const fs: AtomicWriteFs = {
      open: (file, flags) => {
        if (flags === 'r') return Promise.reject(errnoError('EIO'));
        return nodeAtomicWriteFs.open(file, flags);
      },
      rename: (from, to) => nodeAtomicWriteFs.rename(from, to),
      unlink: (file) => nodeAtomicWriteFs.unlink(file),
    };

    await expect(writeFileAtomic(target, 'written', { fs })).rejects.toMatchObject({
      code: 'atomic-write-failed',
    });
  });

  it('rejects a relative target before touching the filesystem', async () => {
    const calls: string[] = [];
    const fs: AtomicWriteFs = {
      open: (file) => {
        calls.push(file);
        return Promise.reject(errnoError('EACCES'));
      },
      rename: () => Promise.resolve(),
      unlink: () => Promise.resolve(),
    };

    await expect(writeFileAtomic('relative/file.txt', 'data', { fs })).rejects.toMatchObject({
      code: 'relative-path',
    });
    expect(calls).toEqual([]);
  });

  it('rejects non-absolute Windows-style drive-relative targets', async () => {
    await expect(writeFileAtomic('C:file.txt', 'data')).rejects.toMatchObject({
      code: 'relative-path',
    });
  });
});
