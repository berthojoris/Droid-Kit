import { createHash } from 'node:crypto';
import path from 'node:path';

import { absolutePathSchema, gitObjectIdSchema, type GitObjectId } from '../domain/index.js';
import {
  PortError,
  cherryPickRequestSchema,
  commitRequestSchema,
  diffRequestSchema,
  gitCommitSchema,
  gitDiffSchema,
  gitRepositorySchema,
  gitStatusSchema,
  gitWorktreeSchema,
  resetRequestSchema,
  worktreeRequestSchema,
  type CherryPickRequest,
  type CommitRequest,
  type DiffRequest,
  type GitCommit,
  type GitDiff,
  type GitPort,
  type GitRepository,
  type GitStatus,
  type GitWorktree,
  type ResetRequest,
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
  private readonly worktrees = new Map<string, { worktree: GitWorktree; dirtyFiles: string[] }>();
  private readonly commits = new Map<string, string[]>();
  private readonly cherryPickConflicts = new Set<string>();
  private resetFails = false;
  private rootDirtyFiles: string[] = [];

  constructor(options: FakeGitOptions) {
    this.repository = gitRepositorySchema.parse({
      root: absolutePathSchema.parse(options.root),
      commonDir: absolutePathSchema.parse(options.commonDir),
      head: gitObjectIdSchema.parse(options.head),
      bare: options.bare ?? false,
    });
    // The initial head is a known commit so a leader rollback can target it.
    this.commits.set(this.repository.head, []);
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
      if (!isInside(this.repository.root, parsed.path)) {
        throw new PortError('invalid-input', 'worktree path is outside the repository');
      }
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
      this.worktrees.set(worktree.path, { worktree, dirtyFiles: [] });
      return worktree;
    });
  }

  removeWorktree(worktreePath: string, force: boolean): Promise<void> {
    return settle(() => {
      const parsed = absolutePathSchema.safeParse(worktreePath);
      if (!parsed.success) throw new PortError('invalid-input', 'worktree path is invalid');
      const entry = this.worktrees.get(parsed.data);
      if (entry === undefined) throw new PortError('invalid-input', 'worktree is not registered');
      if (entry.dirtyFiles.length > 0 && !force) {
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
      if (parsed.paths.length === 0) {
        throw new PortError('invalid-input', 'commit requires at least one path');
      }
      const parent = entry.worktree.head;
      const commit = objectId([parent, parsed.message, parsed.paths.join('\0')].join('\0'));
      const files = [...new Set(parsed.paths)].sort();
      entry.worktree = gitWorktreeSchema.parse({ ...entry.worktree, head: commit });
      entry.dirtyFiles = [];
      this.commits.set(commit, files);
      return gitCommitSchema.parse({
        parent,
        commit,
        filesChanged: files.length,
      });
    });
  }

  cherryPick(request: CherryPickRequest): Promise<GitCommit> {
    return settle(() => {
      const parsed = this.parse(cherryPickRequestSchema, request, 'cherry-pick request');
      const entry = this.worktrees.get(parsed.worktree);
      if (entry === undefined) throw new PortError('git-conflict', 'worktree is not registered');
      if (parsed.expectedHead !== undefined && parsed.expectedHead !== entry.worktree.head) {
        throw new PortError('git-conflict', 'worktree head does not match expectedHead');
      }
      const files = this.commits.get(parsed.commit);
      if (files === undefined) throw new PortError('invalid-input', 'commit is not known');
      if (this.cherryPickConflicts.has(parsed.commit)) {
        throw new PortError('git-conflict', 'cherry-pick would conflict');
      }
      const parent = entry.worktree.head;
      const commit = objectId([parent, parsed.commit, files.join('\0')].join('\0'));
      entry.worktree = gitWorktreeSchema.parse({ ...entry.worktree, head: commit });
      entry.dirtyFiles = [];
      this.commits.set(commit, [...files]);
      return gitCommitSchema.parse({ parent, commit, filesChanged: files.length });
    });
  }

  reset(request: ResetRequest): Promise<GitStatus> {
    return settle(() => {
      const parsed = this.parse(resetRequestSchema, request, 'reset request');
      if (this.resetFails) {
        this.resetFails = false;
        throw new PortError('io', 'reset failed');
      }
      const entry = this.worktrees.get(parsed.worktree);
      if (entry === undefined) throw new PortError('git-conflict', 'worktree is not registered');
      if (parsed.expectedHead !== undefined && parsed.expectedHead !== entry.worktree.head) {
        throw new PortError('git-conflict', 'worktree head does not match expectedHead');
      }
      if (!this.commits.has(parsed.commit)) {
        throw new PortError('invalid-input', 'commit is not known');
      }
      entry.worktree = gitWorktreeSchema.parse({ ...entry.worktree, head: parsed.commit });
      entry.dirtyFiles = [];
      return gitStatusSchema.parse({
        path: entry.worktree.path,
        head: parsed.commit,
        clean: true,
        files: [],
      });
    });
  }

  diff(request: DiffRequest): Promise<GitDiff> {
    return settle(() => {
      const parsed = this.parse(diffRequestSchema, request, 'diff request');
      const entry = this.worktrees.get(parsed.worktree);
      if (entry === undefined) throw new PortError('git-conflict', 'worktree is not registered');
      const files = this.commits.get(parsed.result) ?? [];
      return gitDiffSchema.parse({
        base: parsed.base,
        result: parsed.result,
        sha256: digest(`${parsed.base}:${parsed.result}`),
        filesChanged: files.length,
        files,
      });
    });
  }

  status(worktreePath: string): Promise<GitStatus> {
    return settle(() => {
      const parsed = absolutePathSchema.safeParse(worktreePath);
      if (!parsed.success) throw new PortError('invalid-input', 'worktree path is invalid');
      let nested: { worktree: GitWorktree; dirtyFiles: string[] } | undefined;
      for (const entry of this.worktrees.values()) {
        if (
          isInside(entry.worktree.path, parsed.data) &&
          (nested === undefined || entry.worktree.path.length > nested.worktree.path.length)
        ) {
          nested = entry;
        }
      }
      if (nested !== undefined) {
        return gitStatusSchema.parse({
          path: nested.worktree.path,
          head: nested.worktree.head,
          clean: nested.dirtyFiles.length === 0,
          files: [...nested.dirtyFiles],
        });
      }
      if (!isInside(this.repository.root, parsed.data)) {
        throw new PortError('invalid-input', 'worktree is not registered');
      }
      return gitStatusSchema.parse({
        path: this.repository.root,
        head: this.repository.head,
        clean: this.rootDirtyFiles.length === 0,
        files: [...this.rootDirtyFiles],
      });
    });
  }

  /** Test hook: make the next reset fail after a cherry-pick. */
  failNextReset(): void {
    this.resetFails = true;
  }

  /** Test hook: make a known commit conflict when cherry-picked. */
  markCherryPickConflict(commit: string): void {
    if (!this.commits.has(commit)) throw new PortError('invalid-input', 'commit is not known');
    this.cherryPickConflicts.add(commit);
  }

  /** Test hook: mark a worktree or the main checkout dirty, with optional changed paths. */
  markDirty(worktreePath: string, files: readonly string[] = ['src/changed.ts']): void {
    const entry = this.worktrees.get(worktreePath);
    if (entry !== undefined) {
      entry.dirtyFiles = [...files];
      return;
    }
    if (!isInside(this.repository.root, worktreePath)) {
      throw new PortError('invalid-input', 'worktree is not registered');
    }
    this.rootDirtyFiles = [...files];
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
