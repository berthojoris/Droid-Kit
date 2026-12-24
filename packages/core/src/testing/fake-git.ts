import { createHash } from 'node:crypto';
import path from 'node:path';

import { absolutePathSchema, gitObjectIdSchema, type GitObjectId } from '../domain/index.js';
import {
  PortError,
  commitRequestSchema,
  diffRequestSchema,
  gitCommitSchema,
  gitDiffSchema,
  gitRepositorySchema,
  gitWorktreeSchema,
  worktreeRequestSchema,
  type CommitRequest,
  type DiffRequest,
  type GitCommit,
  type GitDiff,
  type GitPort,
  type GitRepository,
  type GitWorktree,
  type WorktreeRequest,
} from '../ports/index.js';
import { settle } from './settle.js';

export interface FakeGitOptions {
  readonly root: string;
  readonly commonDir: string;
  readonly head: string;
  readonly bare?: boolean;
}

const digest = (input: string): string => createHash('sha256').update(input).digest('hex');
const objectId = (input: string): GitObjectId =>
  gitObjectIdSchema.parse(digest(input).slice(0, 40));

const isInside = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** In-memory Git facade. It models worktree ownership and expected-head conflicts, not objects. */
export class FakeGit implements GitPort {
  private readonly repository: GitRepository;
  private readonly worktrees = new Map<string, { worktree: GitWorktree; dirty: boolean }>();

  constructor(options: FakeGitOptions) {
    this.repository = gitRepositorySchema.parse({
      root: absolutePathSchema.parse(options.root),
      commonDir: absolutePathSchema.parse(options.commonDir),
      head: gitObjectIdSchema.parse(options.head),
      bare: options.bare ?? false,
    });
  }

  discover(cwd: string): Promise<GitRepository> {
    return settle(() => {
      const parsed = absolutePathSchema.safeParse(cwd);
      if (!parsed.success) throw new PortError('invalid-input', 'working directory is invalid');
      if (!isInside(this.repository.root, parsed.data)) {
        throw new PortError('invalid-input', 'working directory is outside the repository');
      }
      return gitRepositorySchema.parse(structuredClone(this.repository));
    });
  }

  createWorktree(request: WorktreeRequest): Promise<GitWorktree> {
    return settle(() => {
      const parsed = this.parse(worktreeRequestSchema, request, 'worktree request');
      if (this.worktrees.has(parsed.path)) {
        throw new PortError('git-conflict', 'worktree path is already registered');
      }
      for (const entry of this.worktrees.values()) {
        if (entry.worktree.branch === parsed.branch) {
          throw new PortError('git-conflict', 'worktree branch is already registered');
        }
      }
      const worktree = gitWorktreeSchema.parse({
        path: parsed.path,
        branch: parsed.branch,
        base: parsed.base,
        head: parsed.base,
      });
      this.worktrees.set(worktree.path, { worktree, dirty: false });
      return worktree;
    });
  }

  removeWorktree(worktreePath: string, force: boolean): Promise<void> {
    return settle(() => {
      const parsed = absolutePathSchema.safeParse(worktreePath);
      if (!parsed.success) throw new PortError('invalid-input', 'worktree path is invalid');
      const entry = this.worktrees.get(parsed.data);
      if (entry === undefined) throw new PortError('invalid-input', 'worktree is not registered');
      if (entry.dirty && !force) {
        throw new PortError('git-conflict', 'worktree has uncommitted changes');
      }
      this.worktrees.delete(parsed.data);
    });
  }

  commit(request: CommitRequest): Promise<GitCommit> {
    return settle(() => {
      const parsed = this.parse(commitRequestSchema, request, 'commit request');
      const entry = this.worktrees.get(parsed.worktree);
      if (entry === undefined) throw new PortError('git-conflict', 'worktree is not registered');
      if (parsed.expectedHead !== undefined && parsed.expectedHead !== entry.worktree.head) {
        throw new PortError('git-conflict', 'worktree head does not match expectedHead');
      }
      const commit = objectId(
        [entry.worktree.head, parsed.message, parsed.paths.join('\0')].join('\0'),
      );
      entry.worktree = gitWorktreeSchema.parse({ ...entry.worktree, head: commit });
      entry.dirty = false;
      return gitCommitSchema.parse({
        parent: entry.worktree.base,
        commit,
        filesChanged: parsed.paths.length,
      });
    });
  }

  diff(request: DiffRequest): Promise<GitDiff> {
    return settle(() => {
      const parsed = this.parse(diffRequestSchema, request, 'diff request');
      const entry = this.worktrees.get(parsed.worktree);
      if (entry === undefined) throw new PortError('git-conflict', 'worktree is not registered');
      return gitDiffSchema.parse({
        base: parsed.base,
        result: parsed.result,
        sha256: digest(`${parsed.base}:${parsed.result}`),
        filesChanged: entry.dirty ? 1 : 0,
      });
    });
  }

  /** Test hook: mark a worktree dirty so non-forced cleanup is refused. */
  markDirty(worktreePath: string): void {
    const entry = this.worktrees.get(worktreePath);
    if (entry === undefined) throw new PortError('invalid-input', 'worktree is not registered');
    entry.dirty = true;
  }

  private parse<T>(
    schema: {
      safeParse: (
        value: unknown,
      ) =>
        | { success: true; data: T }
        | { success: false; error: { issues: readonly { path: PropertyKey[]; code: string }[] } };
    },
    value: unknown,
    label: string,
  ): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`)
        .join(',');
      throw new PortError('invalid-input', `${label} is invalid (${issues})`);
    }
    return parsed.data;
  }
}
