import { mkdir, open, readFile, unlink } from 'node:fs/promises';

import { EvidenceRegistryError } from './errors.js';
import type { EvidenceFs, EvidenceFileHandle } from './fs-port.js';

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string') return code;
  }
  return undefined;
};

export class NodeEvidenceFs implements EvidenceFs {
  async mkdir(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true });
  }

  async readFile(path: string): Promise<Uint8Array | undefined> {
    try {
      return await readFile(path);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined;
      throw new EvidenceRegistryError('io', `cannot read ${path}`, error);
    }
  }

  async writeExclusive(path: string, contents: string): Promise<boolean> {
    let handle: EvidenceFileHandle | undefined;
    let created = false;
    let synced = false;
    try {
      handle = await open(path, 'wx');
      created = true;
      await handle.write(Buffer.from(contents, 'utf8'));
      await handle.sync();
      synced = true;
      await handle.close();
      handle = undefined;
      return true;
    } catch (error) {
      if (handle !== undefined) {
        await handle.close().catch(() => undefined);
      }
      if (created && !synced) {
        // A partially written exclusive file would permanently mask a retry.
        await unlink(path).catch(() => undefined);
      }
      if (errorCode(error) === 'EEXIST') return false;
      throw new EvidenceRegistryError('io', `cannot write ${path}`, error);
    }
  }
}
