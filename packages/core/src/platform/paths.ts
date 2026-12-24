import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { PlatformError } from './errors.js';

export type PathFlavor = 'posix' | 'win32';

const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_PREFIX = /^\\\\[^\\]/;

/**
 * Classifies an absolute host path by the flavour of `path` that can split it. Relative,
 * drive-relative (`C:foo`) and rooted-without-drive (`\foo`) forms are not absolute here.
 */
export const hostPathFlavor = (value: string): PathFlavor | null => {
  if (value.includes('\0')) return null;
  if (WINDOWS_DRIVE_PREFIX.test(value) || WINDOWS_UNC_PREFIX.test(value)) return 'win32';
  if (value.startsWith('/')) return 'posix';
  return null;
};

export const isAbsoluteHostPath = (value: string): boolean => hostPathFlavor(value) !== null;

type PathImpl = typeof path.posix;

const pathImpl = (flavor: PathFlavor): PathImpl => (flavor === 'win32' ? path.win32 : path.posix);

const requireAbsolute = (value: string, role: string): PathFlavor => {
  const flavor = hostPathFlavor(value);
  if (flavor === null) {
    throw new PlatformError(
      'relative-path',
      `${role} path must be absolute and free of NUL bytes: ${JSON.stringify(value)}`,
    );
  }
  return flavor;
};

const escapesContainment = (impl: PathImpl, relative: string): boolean => {
  if (impl.isAbsolute(relative)) return true;
  const firstSegment = relative.split(/[\\/]/)[0];
  return firstSegment === '..';
};

/**
 * Asserts that `candidate` resolves inside `root` using lexical normalisation only. Both paths
 * must be absolute; a candidate reached through `..` or a sibling sharing the root's prefix
 * (`C:\root` vs `C:\root2`) is rejected. Symlinks are not resolved here — use `realPathInside`.
 */
export const assertPathInside = (root: string, candidate: string): void => {
  const rootFlavor = requireAbsolute(root, 'root');
  const candidateFlavor = requireAbsolute(candidate, 'candidate');
  if (rootFlavor !== candidateFlavor) {
    throw new PlatformError(
      'path-escape',
      `candidate ${JSON.stringify(candidate)} and root ${JSON.stringify(root)} use different path flavours`,
    );
  }

  const impl = pathImpl(rootFlavor);
  const relative = impl.relative(impl.normalize(root), impl.normalize(candidate));
  if (relative === '') return;
  if (escapesContainment(impl, relative)) {
    throw new PlatformError(
      'path-escape',
      `candidate ${JSON.stringify(candidate)} escapes root ${JSON.stringify(root)}`,
    );
  }
};

/** Injectable filesystem surface for canonicalisation; keeps `paths.ts` testable without fs. */
export interface PathFs {
  realpath(target: string): Promise<string>;
}

export const nodePathFs: PathFs = {
  realpath: (target) => realpath(target),
};

/**
 * Resolves both root and candidate to canonical paths and re-checks containment, so a symlink,
 * junction or case-folded alias cannot smuggle the candidate outside the root. Returns the
 * canonical candidate path.
 */
export const realPathInside = async (
  root: string,
  candidate: string,
  pathFs: PathFs = nodePathFs,
): Promise<string> => {
  assertPathInside(root, candidate);

  const canonicalise = async (target: string, role: string): Promise<string> => {
    try {
      return await pathFs.realpath(target);
    } catch (cause) {
      throw new PlatformError(
        'realpath-failed',
        `cannot canonicalise ${role} path ${JSON.stringify(target)}`,
        cause,
      );
    }
  };

  const [realRoot, realCandidate] = await Promise.all([
    canonicalise(root, 'root'),
    canonicalise(candidate, 'candidate'),
  ]);

  try {
    assertPathInside(realRoot, realCandidate);
  } catch (cause) {
    throw new PlatformError(
      'symlink-escape',
      `candidate ${JSON.stringify(candidate)} resolves to ${JSON.stringify(realCandidate)}, outside root ${JSON.stringify(root)}`,
      cause,
    );
  }

  return realCandidate;
};
