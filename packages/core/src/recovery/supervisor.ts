import { resolve } from 'node:path';

import {
  ACTIVE_TASK_STATUSES,
  FINISHED_TASK_STATUSES,
  absolutePathSchema,
  runIdSchema,
} from '../domain/index.js';
import { isSchedulerError } from '../scheduler/errors.js';
import {
  acquireRunLock,
  LockLostError,
  type AcquireRunLockOptions,
  type LockFs,
  type LockRecord,
  type RunLockHandle,
} from '../state/lock.js';
import { WorkerError } from '../workers/errors.js';
import { WORKER_ENDED_STATUSES } from '../workers/types.js';
import { RunCancelStore } from './control.js';
import { RecoveryError } from './errors.js';
import {
  type CancelRequest,
  type CancelRequestInput,
  type RecoveryReport,
  type RecoveryScheduler,
  type RecoveryWorkers,
  type RunSupervisorOptions,
} from './types.js';

const ACTIVE_TASKS = new Set<string>(ACTIVE_TASK_STATUSES);
const TERMINAL_WORKERS = new Set<string>(WORKER_ENDED_STATUSES);
const FINISHED_TASKS = new Set<string>(FINISHED_TASK_STATUSES);
const NEEDS_REVIEW_TASKS = new Set(['blocked', 'failed']);

const sortedUnique = (values: Iterable<string>): string[] => [...new Set(values)].sort();

const recoveryFailure = (error: unknown, message: string): RecoveryError =>
  new RecoveryError(
    isSchedulerError(error) || error instanceof WorkerError ? 'state-invalid' : 'io',
    message,
    { cause: error },
  );

const parseRunRoot = (value: string): string => {
  const parsed = absolutePathSchema.safeParse(value);
  if (!parsed.success)
    throw new RecoveryError('invalid-input', 'run root must be an absolute path');
  return resolve(parsed.data);
};

const parseRunId = (value: string): string => {
  const parsed = runIdSchema.safeParse(value);
  if (!parsed.success) throw new RecoveryError('invalid-input', 'run id is invalid');
  return parsed.data;
};

type Ownership = 'ok' | 'no-lock' | 'expired' | 'lost';

/**
 * Owns one run's cancel intent and its crash-recovery observations. The supervisor never guesses
 * that work is safe to resume: it either proves ownership, observes no active work, or reports a
 * blocker for an operator. It only interrupts workers it installed in its own runtime.
 */
export class RunSupervisor {
  readonly runRoot: string;
  readonly runId: string;
  readonly stopIntent: RunCancelStore;
  private readonly fs: LockFs;
  private readonly scheduler: RecoveryScheduler;
  private readonly workers: RecoveryWorkers;
  private readonly lockOptions: Omit<AcquireRunLockOptions, 'runId' | 'fs'>;
  private handle: RunLockHandle | undefined;
  private acquiring: Promise<LockRecord> | undefined;

  constructor(options: RunSupervisorOptions) {
    const { runRoot, runId, fs, scheduler, workers, ...lockOptions } = options;
    this.runRoot = parseRunRoot(runRoot);
    this.runId = parseRunId(runId);
    this.fs = fs;
    this.scheduler = scheduler;
    this.workers = workers;
    this.lockOptions = lockOptions;
    this.stopIntent = new RunCancelStore({
      runRoot: this.runRoot,
      runId: this.runId,
      fs: this.fs,
      ...(lockOptions.clock === undefined ? {} : { clock: lockOptions.clock }),
    });
  }

  get lock(): LockRecord | undefined {
    return this.handle?.record;
  }

  /** Claims the run directory. A live claim from another process is rejected by the lock. */
  async acquire(): Promise<LockRecord> {
    if (this.handle !== undefined) {
      try {
        await this.handle.renew();
        return this.handle.record;
      } catch {
        throw new RecoveryError(
          'not-owner',
          'the run lock is no longer owned; release it before reacquiring',
        );
      }
    }
    if (this.acquiring !== undefined) return this.acquiring;

    const options: AcquireRunLockOptions = {
      ...this.lockOptions,
      runId: this.runId,
      fs: this.fs,
    };
    const acquiring = acquireRunLock(this.runRoot, options).then((handle) => {
      this.handle = handle;
      return handle.record;
    });
    this.acquiring = acquiring;
    try {
      return await acquiring;
    } finally {
      this.acquiring = undefined;
    }
  }

  /** Extends the current claim; throws when this supervisor no longer owns it. */
  async renew(ttlMs?: number): Promise<LockRecord> {
    if (this.handle === undefined) {
      throw new RecoveryError('not-owner', 'no run lock is held by this supervisor');
    }
    return this.handle.renew(ttlMs);
  }

  async release(): Promise<boolean> {
    if (this.handle === undefined) return true;
    const outcome = await this.handle.release();
    if (outcome.released) this.handle = undefined;
    return outcome.released;
  }

  /**
   * Records stop intent before touching workers. A failure to stop a worker or terminalize a task
   * leaves the intent and a blocker in the report; it never rolls the cancellation back.
   */
  async cancel(input: CancelRequestInput = {}): Promise<RecoveryReport> {
    const record = await this.stopIntent.request(input);
    return this.settleCancellation(record);
  }

  /**
   * Classifies a restart without mutating completed work. Cancelled intent wins even if a lock is
   * missing, so a stop recorded before a crash cannot be lost on the next launch.
   */
  async recover(): Promise<RecoveryReport> {
    const cancel = await this.stopIntent.read();
    if (cancel !== undefined) return this.settleCancellation(cancel);

    const ownership = await this.ensureOwnership();
    if (ownership !== 'ok') {
      const blocker =
        ownership === 'no-lock'
          ? 'no run lock is held by this supervisor'
          : ownership === 'expired'
            ? 'the run lock has expired'
            : 'the run lock was lost';
      return { ...this.emptyReport(), status: 'blocked', blockers: [blocker] };
    }

    let expiredTaskIds: readonly string[];
    try {
      expiredTaskIds = this.scheduler.reconcile();
    } catch (error) {
      throw recoveryFailure(error, 'scheduler reconciliation failed');
    }

    let reapedWorkerIds: readonly string[];
    try {
      reapedWorkerIds = await this.workers.reap();
    } catch (error) {
      throw recoveryFailure(error, 'owned workers could not be reaped');
    }

    const tasks = this.scheduler.tasksInOrder();
    const activeTaskIds = sortedUnique(
      tasks.filter((task) => ACTIVE_TASKS.has(task.status)).map((task) => task.id),
    );
    const activeWorkerIds = sortedUnique(
      this.workers
        .records()
        .filter((record) => !TERMINAL_WORKERS.has(record.status))
        .map((record) => record.workerId),
    );
    const remainingTaskIds = sortedUnique(
      tasks.filter((task) => !FINISHED_TASKS.has(task.status)).map((task) => task.id),
    );

    // A stop can race the recovery pass. Read again before reporting resumable or dispatching.
    const lateCancel = await this.stopIntent.read();
    if (lateCancel !== undefined) return this.settleCancellation(lateCancel);

    const report = {
      ...this.emptyReport(),
      reapedWorkerIds: sortedUnique(reapedWorkerIds),
      expiredTaskIds: sortedUnique(expiredTaskIds),
      activeTaskIds,
      activeWorkerIds,
      remainingTaskIds,
    };

    if (activeWorkerIds.length > 0) {
      return {
        ...report,
        status: 'busy',
        blockers: [`${String(activeWorkerIds.length)} owned worker(s) are still active`],
      };
    }

    if (activeTaskIds.length > 0) {
      return {
        ...report,
        status: 'blocked',
        blockers: ['active tasks have no worker owned by this runtime'],
      };
    }

    const reviewTaskIds = sortedUnique(
      tasks.filter((task) => NEEDS_REVIEW_TASKS.has(task.status)).map((task) => task.id),
    );
    if (reviewTaskIds.length > 0) {
      return {
        ...report,
        status: 'blocked',
        blockers: [`${String(reviewTaskIds.length)} task(s) require review before resume`],
      };
    }

    if (remainingTaskIds.length === 0) return { ...report, status: 'completed' };
    return { ...report, status: 'resumable' };
  }

  private emptyReport(): RecoveryReport {
    return {
      status: 'blocked',
      runId: this.runId,
      lock:
        this.handle === undefined
          ? undefined
          : {
              ownerId: this.handle.record.ownerId,
              fencingToken: this.handle.record.fencingToken,
              expiresAt: this.handle.record.expiresAt,
            },
      cancel: undefined,
      reapedWorkerIds: [],
      expiredTaskIds: [],
      activeTaskIds: [],
      activeWorkerIds: [],
      remainingTaskIds: [],
      stoppedWorkerIds: [],
      cancelledTaskIds: [],
      blockers: [],
    };
  }

  private async settleCancellation(cancel: CancelRequest): Promise<RecoveryReport> {
    const blockers: string[] = [];
    let stoppedWorkerIds: readonly string[] = [];
    let cancelledTaskIds: readonly string[] = [];

    try {
      const outcomes = await this.workers.close('run cancelled');
      stoppedWorkerIds = outcomes.map((outcome) => outcome.workerId);
    } catch {
      blockers.push('owned workers could not be stopped');
    }

    try {
      cancelledTaskIds = this.scheduler.cancelAll();
    } catch {
      blockers.push('scheduler tasks could not be cancelled');
    }

    return {
      ...this.emptyReport(),
      status: 'cancelled',
      cancel,
      stoppedWorkerIds: sortedUnique(stoppedWorkerIds),
      cancelledTaskIds: sortedUnique(cancelledTaskIds),
      blockers,
    };
  }

  private async ensureOwnership(): Promise<Ownership> {
    if (this.handle === undefined) return 'no-lock';
    try {
      await this.handle.renew();
    } catch (error) {
      if (error instanceof LockLostError && error.reason === 'expired') return 'expired';
      return 'lost';
    }
    return 'ok';
  }
}
