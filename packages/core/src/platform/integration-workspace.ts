import { lstat, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import { assertPathInside, isAbsoluteHostPath, realPathInside } from './paths.js';
import {
  PortError,
  integrationWorkspaceSchema,
  integrationWorkspaceSpecSchema,
} from '../ports/index.js';
import type {
  GitPort,
  IntegrationWorkspace,
  IntegrationWorkspacePort,
  IntegrationWorkspaceSpec,
} from '../ports/index.js';

const errorCode = (cause: unknown): string | undefined => {
  if (!(cause instanceof Error) || !('code' in cause)) return undefined;
  return typeof cause.code === 'string' ? cause.code : undefined;
};

const samePath = (left: string, right: string): boolean => {
  const normalize = (value: string): string => path.normalize(path.resolve(value));
  return process.platform === 'win32'
    ? normalize(left).toLowerCase() === normalize(right).toLowerCase()
    : normalize(left) === normalize(right);
};

const io = (label: string, cause: unknown): PortError =>
  cause instanceof PortError
    ? cause
    : new PortError(
        'io',
        `${label} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      );

/** Reject a symlink or junction in an existing parent before recursive creation follows it. */
const assertControlledParent = async (root: string, parent: string): Promise<void> => {
  const relative = path.relative(root, parent);
  if (relative === '') return;
  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new PortError('invalid-input', 'workspace parent is not a controlled directory');
      }
    } catch (cause) {
      if (errorCode(cause) === 'ENOENT') return;
      throw cause;
    }
  }
};

/** Git-backed workspace under the repository's `.omd` tree; no user checkout is mutated. */
export class NodeIntegrationWorkspace implements IntegrationWorkspacePort {
  private readonly git: GitPort;
  private readonly owned = new Map<string, { readonly runId: string; readonly base: string }>();

  constructor(git: GitPort) {
    this.git = git;
  }

  private key(value: string): string {
    return process.platform === 'win32' ? value.toLowerCase() : value;
  }

  async ensure(raw: IntegrationWorkspaceSpec, signal: AbortSignal): Promise<IntegrationWorkspace> {
    if (signal.aborted) throw new PortError('aborted', 'integration workspace was cancelled');
    const parsed = integrationWorkspaceSpecSchema.safeParse(raw);
    if (!parsed.success) throw new PortError('invalid-input', 'workspace spec is invalid');
    const spec = parsed.data;
    if (!isAbsoluteHostPath(spec.repositoryRoot) || !isAbsoluteHostPath(spec.path)) {
      throw new PortError('invalid-input', 'workspace paths must be absolute');
    }
    let repositoryRoot: string;
    try {
      repositoryRoot = await realpath(spec.repositoryRoot);
    } catch (cause) {
      throw io('canonicalise repository root', cause);
    }
    assertPathInside(repositoryRoot, spec.path);
    const repository = await this.git.discover(repositoryRoot);

    const parent = path.dirname(spec.path);
    try {
      await assertControlledParent(repositoryRoot, parent);
      await mkdir(parent, { recursive: true });
      await realPathInside(repositoryRoot, parent);
    } catch (cause) {
      throw io('prepare workspace parent', cause);
    }

    let existing: Awaited<ReturnType<typeof lstat>> | undefined;
    try {
      existing = await lstat(spec.path);
    } catch (cause) {
      if (errorCode(cause) !== 'ENOENT') throw io('inspect workspace', cause);
    }
    if (existing !== undefined) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        throw new PortError('invalid-input', 'workspace path is not a controlled directory');
      }
      let checkout: string;
      try {
        checkout = await realpath(spec.path);
        await realPathInside(repositoryRoot, checkout);
      } catch (cause) {
        throw io('canonicalise workspace', cause);
      }
      if (!samePath(checkout, spec.path)) {
        throw new PortError('invalid-input', 'workspace path is not canonical');
      }
      // Adoption is deliberately limited to checkouts this adapter created. A cold adapter (or a
      // second process) must fail closed instead of trusting a path that happens to exist.
      const known = this.owned.get(this.key(checkout));
      if (known === undefined) {
        throw new PortError('git-conflict', 'existing workspace is not owned by this adapter');
      }
      if (known.runId !== spec.runId || !samePath(known.base, spec.base)) {
        throw new PortError(
          'git-conflict',
          'existing workspace belongs to a different run or base',
        );
      }
      const discovered = await this.git.discover(checkout);
      if (!samePath(discovered.root, checkout)) {
        throw new PortError('invalid-input', 'workspace is not a repository root');
      }
      if (!samePath(discovered.commonDir, repository.commonDir)) {
        throw new PortError('invalid-input', 'workspace belongs to another repository');
      }
      const status = await this.git.status(checkout);
      if (!status.clean) {
        throw new PortError('io', 'existing workspace is not clean');
      }
      return integrationWorkspaceSchema.parse({ ...spec, path: checkout, head: status.head });
    }

    const target = path.join(parent, path.basename(spec.path));
    assertPathInside(repositoryRoot, target);
    const created = await this.git.createWorktree({
      path: target,
      branch: spec.branch,
      base: spec.base,
    });
    if (!samePath(created.path, target)) {
      throw new PortError('io', 'Git created the workspace at an unexpected path');
    }
    this.owned.set(this.key(target), { runId: spec.runId, base: spec.base });
    return integrationWorkspaceSchema.parse({ ...spec, path: target, head: created.head });
  }

  async close(workspace: IntegrationWorkspace, force: boolean): Promise<void> {
    const parsed = integrationWorkspaceSchema.safeParse(workspace);
    if (!parsed.success) throw new PortError('invalid-input', 'workspace is invalid');
    await this.git.removeWorktree(parsed.data.path, force);
    this.owned.delete(this.key(parsed.data.path));
  }
}
