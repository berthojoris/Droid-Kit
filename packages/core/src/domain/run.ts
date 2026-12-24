import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  maxAttemptsSchema,
  maxWorkersSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  runIdSchema,
  utcTimestampSchema,
} from './primitives.js';

export const RUN_STATUSES = [
  'created',
  'clarifying',
  'planning',
  'reviewing-plan',
  'planned',
  'ready',
  'executing',
  'verifying',
  'reviewing-code',
  'blocked',
  'failed',
  'cancelling',
  'cancelled',
  'completed',
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

/** Per-run caps. Absent keys fall back to the effective config defaults. */
export const runBudgetSchema = z.strictObject({
  maxWorkers: maxWorkersSchema.optional(),
  maxAttempts: maxAttemptsSchema.optional(),
  taskTimeoutMs: positiveIntSchema.optional(),
  runTimeoutMs: positiveIntSchema.optional(),
});
export type RunBudget = z.infer<typeof runBudgetSchema>;

const runBaseSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: runIdSchema,
  status: runStatusSchema,
  planRevision: nonNegativeIntSchema,
  projectRoot: absolutePathSchema,
  gitCommonDir: absolutePathSchema,
  worktreePath: absolutePathSchema,
  stateRoot: absolutePathSchema,
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
  budget: runBudgetSchema.optional(),
});

export const runSchema = runBaseSchema.refine(
  (run) => Date.parse(run.updatedAt) >= Date.parse(run.createdAt),
  { error: 'updatedAt must not precede createdAt', path: ['updatedAt'] },
);
export type Run = z.infer<typeof runSchema>;
