import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  gitObjectIdSchema,
  repoRelativePathSchema,
  runIdSchema,
  taskIdSchema,
  utcTimestampSchema,
} from '../domain/index.js';
import { branchNameSchema } from '../ports/git.js';

export const WORKTREE_STATUSES = ['creating', 'ready', 'failed', 'removed'] as const;
export const worktreeStatusSchema = z.enum(WORKTREE_STATUSES);
export type WorktreeStatus = z.infer<typeof worktreeStatusSchema>;

export const worktreeIdSchema = z
  .string()
  .regex(/^w-[a-z0-9][a-z0-9-]{0,60}$/, 'expected a generated worktree id');
export type WorktreeId = z.infer<typeof worktreeIdSchema>;

/**
 * Generated or caller-supplied branch. Generated names are additionally slugged; a supplied name
 * may not escape the `omd/` namespace or use ref syntax Git cannot check out on every host.
 */
export const omdBranchSchema = branchNameSchema
  .refine((value) => value.startsWith('omd/') && value.length > 4, 'expected an omd/ branch')
  .refine(
    (value) =>
      value
        .slice(4)
        .split('/')
        .every(
          (segment) =>
            segment.length > 0 &&
            segment !== '.' &&
            segment !== '..' &&
            !segment.startsWith('.') &&
            !segment.endsWith('.') &&
            !segment.endsWith('.lock') &&
            /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment),
        ),
    'unsafe omd/ branch name',
  );

export const worktreeCreateInputSchema = z
  .strictObject({
    runId: runIdSchema,
    taskId: taskIdSchema,
    writePaths: z.array(repoRelativePathSchema).min(1).max(128),
    base: gitObjectIdSchema.optional(),
    branch: omdBranchSchema.optional(),
  })
  .refine(
    (input) => new Set(input.writePaths).size === input.writePaths.length,
    'writePaths must be unique',
  );
export type WorktreeCreateInput = z.infer<typeof worktreeCreateInputSchema>;

export const worktreeRecordSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    worktreeId: worktreeIdSchema,
    runId: runIdSchema,
    taskId: taskIdSchema,
    repositoryRoot: absolutePathSchema,
    commonDir: absolutePathSchema,
    path: absolutePathSchema,
    branch: omdBranchSchema,
    base: gitObjectIdSchema,
    head: gitObjectIdSchema,
    writePaths: z.array(repoRelativePathSchema).min(1).max(128),
    status: worktreeStatusSchema,
    createdAt: utcTimestampSchema,
    updatedAt: utcTimestampSchema,
    failureCode: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,63}$/)
      .optional(),
    removedAt: utcTimestampSchema.optional(),
  })
  .superRefine((record, context) => {
    const created = Date.parse(record.createdAt);
    const updated = Date.parse(record.updatedAt);
    if (updated < created) {
      context.addIssue({
        code: 'custom',
        path: ['updatedAt'],
        message: 'updatedAt must not precede createdAt',
      });
    }
    if (new Set(record.writePaths).size !== record.writePaths.length) {
      context.addIssue({
        code: 'custom',
        path: ['writePaths'],
        message: 'writePaths must be unique',
      });
    }
    if (record.status === 'failed' && record.failureCode === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['failureCode'],
        message: 'a failed worktree requires a failure code',
      });
    }
    if (record.status !== 'failed' && record.failureCode !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['failureCode'],
        message: 'only a failed worktree may carry a failure code',
      });
    }
    if (record.status === 'removed') {
      if (record.removedAt === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['removedAt'],
          message: 'a removed worktree requires removedAt',
        });
      }
    } else if (record.removedAt !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['removedAt'],
        message: 'only a removed worktree may carry removedAt',
      });
    }
  });
export type WorktreeRecord = z.infer<typeof worktreeRecordSchema>;

export const worktreeScopeSchema = z
  .strictObject({
    worktreeId: worktreeIdSchema,
    base: gitObjectIdSchema,
    head: gitObjectIdSchema,
    clean: z.boolean(),
    files: z.array(repoRelativePathSchema).max(10_000),
  })
  .refine(
    (scope) =>
      scope.clean === (scope.files.length === 0) &&
      new Set(scope.files).size === scope.files.length,
    'scope files and clean flag are inconsistent',
  );
export type WorktreeScope = z.infer<typeof worktreeScopeSchema>;
