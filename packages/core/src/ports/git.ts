import { z } from 'zod';

import {
  absolutePathSchema,
  gitObjectIdSchema,
  nonNegativeIntSchema,
  repoRelativePathSchema,
  sha256Schema,
} from '../domain/index.js';

export const branchNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'expected a safe branch name')
  .refine((value) => !value.includes('..') && !value.includes('//'), 'unsafe branch name');

export const gitRepositorySchema = z.strictObject({
  root: absolutePathSchema,
  commonDir: absolutePathSchema,
  head: gitObjectIdSchema,
  bare: z.boolean(),
});
export type GitRepository = z.infer<typeof gitRepositorySchema>;

export const worktreeRequestSchema = z.strictObject({
  path: absolutePathSchema,
  branch: branchNameSchema,
  base: gitObjectIdSchema,
});
export type WorktreeRequest = z.infer<typeof worktreeRequestSchema>;

export const gitWorktreeSchema = z.strictObject({
  path: absolutePathSchema,
  branch: branchNameSchema,
  base: gitObjectIdSchema,
  head: gitObjectIdSchema,
});
export type GitWorktree = z.infer<typeof gitWorktreeSchema>;

export const commitRequestSchema = z.strictObject({
  worktree: absolutePathSchema,
  message: z
    .string()
    .min(1)
    .max(2000)
    .refine((value) => !value.includes('\0')),
  paths: z.array(repoRelativePathSchema).max(256),
  expectedHead: gitObjectIdSchema.optional(),
});
export type CommitRequest = z.infer<typeof commitRequestSchema>;

export const cherryPickRequestSchema = z.strictObject({
  worktree: absolutePathSchema,
  commit: gitObjectIdSchema,
  expectedHead: gitObjectIdSchema.optional(),
});
export type CherryPickRequest = z.infer<typeof cherryPickRequestSchema>;

export const gitCommitSchema = z.strictObject({
  parent: gitObjectIdSchema,
  commit: gitObjectIdSchema,
  filesChanged: nonNegativeIntSchema,
});
export type GitCommit = z.infer<typeof gitCommitSchema>;

export const diffRequestSchema = z.strictObject({
  worktree: absolutePathSchema,
  base: gitObjectIdSchema,
  result: gitObjectIdSchema,
});
export type DiffRequest = z.infer<typeof diffRequestSchema>;

export const gitDiffSchema = z
  .strictObject({
    base: gitObjectIdSchema,
    result: gitObjectIdSchema,
    sha256: sha256Schema,
    filesChanged: nonNegativeIntSchema,
    files: z.array(repoRelativePathSchema).max(10_000),
  })
  .refine(
    (diff) =>
      diff.files.length === diff.filesChanged && new Set(diff.files).size === diff.files.length,
    'diff files must be unique and match filesChanged',
  );
export type GitDiff = z.infer<typeof gitDiffSchema>;

export const resetRequestSchema = z.strictObject({
  worktree: absolutePathSchema,
  commit: gitObjectIdSchema,
  expectedHead: gitObjectIdSchema.optional(),
});
export type ResetRequest = z.infer<typeof resetRequestSchema>;

export const gitStatusSchema = z
  .strictObject({
    path: absolutePathSchema,
    head: gitObjectIdSchema,
    clean: z.boolean(),
    files: z.array(repoRelativePathSchema).max(10_000),
  })
  .refine(
    (status) =>
      status.clean === (status.files.length === 0) &&
      new Set(status.files).size === status.files.length,
    'status clean flag and changed files are inconsistent',
  );
export type GitStatus = z.infer<typeof gitStatusSchema>;

/**
 * Git facade. Worktree creation, commit and diff are explicit commands; there is no generic
 * "run git" escape hatch, and disposable cleanup is always opt-in.
 */
export interface GitPort {
  discover(cwd: string): Promise<GitRepository>;
  createWorktree(request: WorktreeRequest): Promise<GitWorktree>;
  removeWorktree(path: string, force: boolean): Promise<void>;
  commit(request: CommitRequest): Promise<GitCommit>;
  /** Applies one commit onto the current worktree head; a conflict is aborted and reported. */
  cherryPick(request: CherryPickRequest): Promise<GitCommit>;
  /**
   * Forces an owned worktree back to `commit`. Only the integration leader may use this, and only
   * to roll back its own cherry-pick after a failed gate; untracked leader-owned files are dropped.
   */
  reset(request: ResetRequest): Promise<GitStatus>;
  diff(request: DiffRequest): Promise<GitDiff>;
  status(path: string): Promise<GitStatus>;
}
