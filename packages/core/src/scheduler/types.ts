import { z } from 'zod';

import {
  SCHEMA_VERSION,
  maxWorkersSchema,
  runIdSchema,
  taskIdSchema,
  taskSchema,
  type Task,
  type TaskLease,
  utcTimestampSchema,
} from '../domain/index.js';
import { FAILURE_CLASSES, type FailureClass } from '../policy/index.js';
import { lockTtlSchema } from '../state/lock.js';
import type { Clock } from '../state/index.js';

const MAX_BACKOFF_MS = 86_400_000;
const MAX_TOTAL_ATTEMPTS = 10_000;

const backoffSchema = z
  .strictObject({
    baseMs: z.int().min(0).max(MAX_BACKOFF_MS).default(5_000),
    maxMs: z.int().min(0).max(MAX_BACKOFF_MS).default(300_000),
  })
  .refine((backoff) => backoff.maxMs >= backoff.baseMs, {
    error: 'backoff maxMs must not be smaller than baseMs',
    path: ['maxMs'],
  });

export const schedulerOptionsSchema = z.strictObject({
  maxConcurrency: maxWorkersSchema,
  leaseTtlMs: lockTtlSchema.default(60_000),
  /** Hard cap on attempts actually started across the run. Defaults to the sum of task caps. */
  maxTotalAttempts: z.int().min(1).max(MAX_TOTAL_ATTEMPTS).optional(),
  backoff: backoffSchema.default({ baseMs: 5_000, maxMs: 300_000 }),
});
export type SchedulerOptions = z.infer<typeof schedulerOptionsSchema>;
export type SchedulerOptionsInput = z.input<typeof schedulerOptionsSchema>;

export const schedulerFailureClassSchema = z.enum(FAILURE_CLASSES);
export type SchedulerFailureClass = FailureClass;

export const schedulerFailureSchema = z.strictObject({
  failure: schedulerFailureClassSchema,
  reason: z.string().min(1).max(500),
  at: utcTimestampSchema,
});
export type SchedulerFailure = z.infer<typeof schedulerFailureSchema>;

const retryEntrySchema = z.strictObject({
  taskId: taskIdSchema,
  at: utcTimestampSchema,
});

const failureEntrySchema = schedulerFailureSchema.extend({ taskId: taskIdSchema });

const fencingEntrySchema = z.strictObject({
  taskId: taskIdSchema,
  fencingToken: z.int().positive(),
});

export const schedulerStateSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  runId: runIdSchema,
  tasks: z.array(taskSchema).min(1).max(64),
  retryAt: z.array(retryEntrySchema).max(64).default([]),
  failures: z.array(failureEntrySchema).max(64).default([]),
  /** Highest token issued across the run; a per-task entry can never outrun it. */
  fencingHighWater: z.int().positive(),
  /** Highest minted token per task, retained after a lease is cleared or expires. */
  fencingTokens: z.array(fencingEntrySchema).max(64),
  lastNow: utcTimestampSchema,
});
export type SchedulerState = z.infer<typeof schedulerStateSchema>;

export interface SchedulerEnvironment {
  readonly clock?: Clock;
  /** Used only for case-folding declared write paths; production uses the host platform. */
  readonly platform?: NodeJS.Platform;
}

export interface SchedulerConfig extends SchedulerOptions {
  readonly maxTotalAttempts: number;
}

export interface SchedulerClaimResult {
  readonly task: Task;
  readonly lease: TaskLease;
}

export interface SchedulerFailResult {
  readonly task: Task;
  readonly retry: boolean;
  readonly retryAt: string | null;
  readonly reason: string;
  readonly reconcileRequired: boolean;
  readonly blockedTaskIds: readonly string[];
}

export interface SchedulerStats {
  readonly total: number;
  readonly pending: number;
  readonly ready: number;
  readonly active: number;
  readonly completed: number;
  readonly failed: number;
  readonly blocked: number;
  readonly cancelled: number;
  readonly superseded: number;
  readonly attemptsUsed: number;
  readonly attemptsRemaining: number;
  readonly maxConcurrency: number;
}
