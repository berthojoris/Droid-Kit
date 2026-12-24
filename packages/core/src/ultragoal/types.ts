import { z } from 'zod';

import type { PlanCard } from '../conformance/index.js';
import { evidenceIdSchema, positiveIntSchema, type Task } from '../domain/index.js';
import type { GoalRecord, GoalStore } from '../goal/index.js';
import { completeGoalInputSchema } from '../goal/types.js';

const summarySchema = z.string().min(1).max(2000);

export const ULTRAGOAL_RUN_STATUSES = ['completed', 'blocked', 'failed'] as const;
export const ultragoalRunStatusSchema = z.enum(ULTRAGOAL_RUN_STATUSES);
export type UltragoalRunStatus = z.infer<typeof ultragoalRunStatusSchema>;

export const teamTaskResultSchema = z
  .strictObject({
    status: ultragoalRunStatusSchema,
    evidenceIds: z
      .array(evidenceIdSchema)
      .max(64)
      .refine((ids) => new Set(ids).size === ids.length, 'evidence ids must be unique'),
    summary: summarySchema,
  })
  .refine((result) => result.status !== 'completed' || result.evidenceIds.length > 0, {
    error: 'a completed task must report at least one evidence id',
    path: ['evidenceIds'],
  });
export type TeamTaskResult = z.infer<typeof teamTaskResultSchema>;

export interface TeamTaskInput {
  readonly goal: GoalRecord;
  readonly task: Task;
  readonly signal: AbortSignal;
}

/**
 * A bridge owns worker selection, worktree isolation and integration. The loop accepts only a
 * final task result and has no way to prove a bridge actually integrated it; wiring T031/T033
 * into a production bridge is separate work. `summary` is diagnostic input and is never persisted
 * in the goal ledger.
 */
export interface TeamBridge {
  execute(input: TeamTaskInput): Promise<TeamTaskResult>;
}

export const goalFinalGateEvidenceSchema = completeGoalInputSchema.omit({
  goalId: true,
  expectedRevision: true,
  planCard: true,
});
export type GoalFinalGateEvidence = z.infer<typeof goalFinalGateEvidenceSchema>;

export interface GoalFinalGateInput {
  readonly goal: GoalRecord;
  readonly planCard: PlanCard;
  readonly signal: AbortSignal;
}

/**
 * The final gate must execute the cleanup, post-clean verification, final targeted verification
 * and independent code/architecture review, then return the evidence ids those gates persisted.
 * The loop validates the shape; the goal ledger validates freshness, ordering and approvals.
 */
export interface GoalFinalGates {
  evaluate(input: GoalFinalGateInput): Promise<GoalFinalGateEvidence>;
}

export interface UltragoalLoopOptions {
  readonly store: GoalStore;
  readonly goalId: string;
  readonly bridge: TeamBridge;
  /** Strict completion is mandatory; without a gate runner the loop cannot close a goal. */
  readonly finalGates?: GoalFinalGates;
  readonly planCard: unknown;
  readonly maxParallel?: number;
  readonly maxTasksPerRun?: number;
  /** Platform used for case-insensitive write-scope comparison; defaults to `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** Re-dispatch failed tasks that still have attempt budget; default false. */
  readonly retryFailed?: boolean;
  /** Re-dispatch blocked tasks that still have attempt budget; default false. */
  readonly retryBlocked?: boolean;
}

export const ultragoalConfigSchema = z.strictObject({
  maxParallel: positiveIntSchema.max(8),
  maxTasksPerRun: positiveIntSchema.max(256),
});

export interface UltragoalRunResult {
  readonly goal: GoalRecord;
  readonly status: UltragoalRunStatus;
  readonly executedTaskIds: readonly string[];
  readonly remainingTaskIds: readonly string[];
}
