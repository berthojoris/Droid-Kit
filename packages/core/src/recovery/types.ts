import { z } from 'zod';

import {
  SCHEMA_VERSION,
  hasControlCharacters,
  runIdSchema,
  utcTimestampSchema,
  type Task,
} from '../domain/index.js';
import type { AcquireRunLockOptions, LockOwnerSummary } from '../state/lock.js';
import type { WorkerRecord } from '../workers/types.js';

export const CANCEL_REASON_MAX_LENGTH = 500;
export const CANCEL_REQUESTER_MAX_LENGTH = 256;

/** A stable id for the person or component that requested the stop. */
export const cancelRequesterSchema = z
  .string()
  .min(1)
  .max(CANCEL_REQUESTER_MAX_LENGTH)
  .refine((value) => !hasControlCharacters(value), 'requester must not contain control characters');

/** Store the operator's reason, bounded and without control characters. */
export const cancelReasonSchema = z
  .string()
  .min(1)
  .max(CANCEL_REASON_MAX_LENGTH)
  .refine((value) => !hasControlCharacters(value), 'reason must not contain control characters');

/**
 * Best-effort stop metadata. The empty `cancel.intent` marker is the durable authority; this
 * record carries the requester and reason when the writer survived long enough to publish it.
 */
export const cancelRequestSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  runId: runIdSchema,
  requestedAt: utcTimestampSchema,
  requestedBy: cancelRequesterSchema,
  reason: cancelReasonSchema,
});
export type CancelRequest = z.infer<typeof cancelRequestSchema>;

export interface CancelRequestInput {
  readonly reason?: string;
  readonly requestedBy?: string;
}

export const RECOVERY_STATUSES = [
  'completed',
  'resumable',
  'busy',
  'blocked',
  'cancelled',
] as const;
export type RecoveryStatus = (typeof RECOVERY_STATUSES)[number];

export type RecoveryLockSummary = Pick<LockOwnerSummary, 'ownerId' | 'fencingToken' | 'expiresAt'>;

/**
 * Outcome of one recovery pass. `resumable` means no work is active and the caller may continue;
 * `blocked` means the state is unsafe to resume automatically; `busy` means owned workers still
 * need to settle before a resume is safe.
 */
export interface RecoveryReport {
  readonly status: RecoveryStatus;
  readonly runId: string;
  readonly lock: RecoveryLockSummary | undefined;
  readonly cancel: CancelRequest | undefined;
  readonly reapedWorkerIds: readonly string[];
  readonly expiredTaskIds: readonly string[];
  readonly activeTaskIds: readonly string[];
  readonly activeWorkerIds: readonly string[];
  readonly remainingTaskIds: readonly string[];
  readonly stoppedWorkerIds: readonly string[];
  readonly cancelledTaskIds: readonly string[];
  readonly blockers: readonly string[];
}

export interface RecoveryTask {
  readonly id: string;
  readonly status: Task['status'];
}

export interface RecoveryWorker {
  readonly workerId: string;
  readonly status: WorkerRecord['status'];
}

export interface RecoveryWorkerOutcome {
  readonly workerId: string;
}

/** The scheduler surface recovery needs; `Scheduler` implements it without adapters. */
export interface RecoveryScheduler {
  reconcile(): readonly string[];
  tasksInOrder(): readonly RecoveryTask[];
  /** Terminates every unfinished task for a run-level stop; returns the changed task ids. */
  cancelAll(): readonly string[];
}

/** The worker surface recovery needs; `WorkerRuntime` implements it without adapters. */
export interface RecoveryWorkers {
  reap(): Promise<readonly string[]>;
  close(reason: string): Promise<readonly RecoveryWorkerOutcome[]>;
  records(): readonly RecoveryWorker[];
}

export interface RunSupervisorOptions extends Omit<AcquireRunLockOptions, 'newTempId'> {
  readonly runRoot: string;
  readonly scheduler: RecoveryScheduler;
  readonly workers: RecoveryWorkers;
}
