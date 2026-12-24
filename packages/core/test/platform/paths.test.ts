import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  assertPathInside,
  hostPathFlavor,
  isAbsoluteHostPath,
  nodePathFs,
  PlatformError,
  realPathInside,
  type PathFs,
} from '../../src/platform/index.js';

const escapeCode = async (run: () => unknown): Promise<string> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(PlatformError);
    return (error as PlatformError).code;
  }
  throw new Error('expected a PlatformError');
};

describe('hostPathFlavor', () => {
  it('classifies posix, drive and UNC absolute paths', () => {
    expect(hostPathFlavor('/srv/omd')).toBe('posix');
    expect(hostPathFlavor('C:\\work\\omd')).toBe('win32');
    expect(hostPathFlavor('c:/work/omd')).toBe('win32');
    expect(hostPathFlavor('\\\\server\\share\\omd')).toBe('win32');
    expect(isAbsoluteHostPath('/srv/omd')).toBe(true);
    expect(isAbsoluteHostPath('C:\\work')).toBe(true);
  });

  it('rejects relative, drive-relative and rooted forms without a drive', () => {
    expect(hostPathFlavor('work/omd')).toBeNull();
    expect(hostPathFlavor('./omd')).toBeNull();
    expect(hostPathFlavor('C:work')).toBeNull();
    expect(hostPathFlavor('\\work')).toBeNull();
    expect(hostPathFlavor('/srv/\0omd')).toBeNull();
    expect(isAbsoluteHostPath('')).toBe(false);
  });
});

describe('assertPathInside', () => {
  it('accepts the root itself and nested descendants', () => {
    expect(() => {
      assertPathInside('C:\\root', 'C:\\root');
    }).not.toThrow();
    expect(() => {
      assertPathInside('C:\\root', 'C:\\root\\a\\b.txt');
    }).not.toThrow();
    expect(() => {
      assertPathInside('/root', '/root/a/b.txt');
    }).not.toThrow();
    expect(() => {
      assertPathInside('/root', '/root/');
    }).not.toThrow();
  });

  it('accepts Windows drive case differences and separators', () => {
    expect(() => {
      assertPathInside('C:\\root', 'c:/ROOT/a/b.txt');
    }).not.toThrow();
    expect(() => {
      assertPathInside('\\\\server\\share\\root', '\\\\SERVER\\share\\root\\a');
    }).not.toThrow();
  });

  it('rejects a candidate that climbs out with ..', () => {
    expect(() => {
      assertPathInside('C:\\root', 'C:\\root\\..\\root2');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('C:\\root', 'C:\\root\\a\\..\\..\\other');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('/root', '/root/../etc/passwd');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('/root', '/root/a/../../etc');
    }).toThrow(PlatformError);
  });

  it('rejects a sibling that shares the root prefix', () => {
    expect(() => {
      assertPathInside('C:\\root', 'C:\\root2');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('C:\\root', 'C:\\root2\\a');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('/root', '/root2/a');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('C:\\root', 'C:\\root2\\..\\root\\a');
    }).not.toThrow();
  });

  it('rejects relative inputs on both flavours', () => {
    expect(() => {
      assertPathInside('root', '/root/a');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('/root', 'a/b');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('C:\\root', 'a\\b');
    }).toThrow(PlatformError);
  });

  it('rejects a candidate on a different flavour than the root', () => {
    expect(() => {
      assertPathInside('/root', 'C:\\root\\a');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('C:\\root', '/root/a');
    }).toThrow(PlatformError);
  });

  it('does not accept trailing-separator tricks', () => {
    expect(() => {
      assertPathInside('C:\\root', 'C:\\root\\..\\');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('/root', '/root/..');
    }).toThrow(PlatformError);
    expect(() => {
      assertPathInside('/root', '/root/');
    }).not.toThrow();
  });

  it('reports path and relative failures with typed codes', async () => {
    expect(
      await escapeCode(() => {
        assertPathInside('/root', '/root2');
      }),
    ).toBe('path-escape');
    expect(
      await escapeCode(() => {
        assertPathInside('root', '/root/a');
      }),
    ).toBe('relative-path');
    expect(
      await escapeCode(() => {
        assertPathInside('/root', 'C:\\root');
      }),
    ).toBe('path-escape');
  });

  it('accepts paths containing spaces and Unicode', () => {
    expect(() => {
      assertPathInside('C:\\Program Files\\Ömega', 'C:\\Program Files\\Ömega\\spaced file ✓.txt');
    }).not.toThrow();
    expect(() => {
      assertPathInside('/tmp/über dir', '/tmp/über dir/файл.txt');
    }).not.toThrow();
  });
});

describe('realPathInside', () => {
  let workspace: string;
  let root: string;

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'omd paths '));
    root = path.join(workspace, 'root');
    await mkdir(path.join(root, 'nested'), { recursive: true });
    await writeFile(path.join(root, 'nested', 'file.txt'), 'ok');
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('returns the canonical candidate inside the root', async () => {
    const resolved = await realPathInside(root, path.join(root, 'nested', 'file.txt'));
    expect(resolved).toBe(await nodePathFs.realpath(path.join(root, 'nested', 'file.txt')));
  });

  it('accepts a root and candidate with spaces and Unicode', async () => {
    const unicodeRoot = path.join(workspace, 'spaced ünïcode');
    await mkdir(unicodeRoot);
    await writeFile(path.join(unicodeRoot, 'a b.txt'), 'ok');
    await expect(realPathInside(unicodeRoot, path.join(unicodeRoot, 'a b.txt'))).resolves.toContain(
      'a b.txt',
    );
  });

  it('rejects a lexical escape before touching the filesystem', async () => {
    const watched: string[] = [];
    const spyFs: PathFs = {
      realpath: (target) => {
        watched.push(target);
        return Promise.resolve(target);
      },
    };
    const code = await escapeCode(() =>
      realPathInside(root, path.join(root, '..', 'outside.txt'), spyFs),
    );
    expect(code).toBe('path-escape');
    expect(watched).toEqual([]);
  });

  it('rejects a relative candidate', async () => {
    expect(await escapeCode(() => realPathInside(root, 'nested/file.txt'))).toBe('relative-path');
  });

  it('surfaces a missing candidate as realpath-failed', async () => {
    expect(await escapeCode(() => realPathInside(root, path.join(root, 'missing.txt')))).toBe(
      'realpath-failed',
    );
  });

  it('rejects a symlink that resolves outside the root', async () => {
    const outside = path.join(workspace, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'secret.txt'), 'secret');
    const link = path.join(root, 'link');
    try {
      await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch {
      // Creating links needs Developer Mode or elevation on some Windows hosts.
      return;
    }

    expect(await escapeCode(() => realPathInside(root, path.join(link, 'secret.txt')))).toBe(
      'symlink-escape',
    );
  });

  it('accepts a symlink that resolves inside the root', async () => {
    const link = path.join(root, 'inside-link');
    try {
      await symlink(
        path.join(root, 'nested'),
        link,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    } catch {
      return;
    }

    await expect(realPathInside(root, path.join(link, 'file.txt'))).resolves.toContain('file.txt');
  });
});
