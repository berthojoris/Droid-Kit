import { systemClock, type Clock } from '../state/index.js';

import { MissionError } from './errors.js';
import { missionStatusView, NodeMissionStore } from './store.js';
import {
  missionEvidenceSchema,
  missionTaskResultSchema,
  type MissionRecord,
  type MissionStatusView,
  type MissionTask,
  type MissionTaskResult,
} from './types.js';

export interface MissionExecutorPort {
  execute(input: {
    readonly missionId: string;
    readonly taskId: string;
    readonly attempt: number;
    readonly prompt: string;
    readonly cwd: string;
    readonly signal: AbortSignal;
  }): Promise<MissionTaskResult>;
}

export interface MissionRunnerOptions {
  readonly clock?: Clock;
  readonly taskTimeoutMs?: number;
  readonly lockTtlMs?: number;
}

export interface MissionRunOptions {
  readonly signal?: AbortSignal;
  readonly dryRun?: boolean;
}

export interface MissionRunResult {
  readonly status: MissionRecord['status'];
  readonly executedTaskIds: readonly string[];
  readonly view: MissionStatusView;
  readonly dryRun: boolean;
}

const DEFAULT_TASK_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_LOCK_TTL_MS = 15 * 60_000;

const bounded = (value: number | undefined, fallback: number, min: number, max: number): number =>
  value === undefined || !Number.isFinite(value) ? fallback : Math.min(max, Math.max(min, value));

const abortError = (): MissionError => new MissionError('cancelled', 'mission was cancelled');

interface TimedSignal {
  readonly signal: AbortSignal;
  readonly timedOut: () => boolean;
  readonly cleanup: () => void;
}

const timedSignal = (parent: AbortSignal, timeoutMs: number): TimedSignal => {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = (): void => {
    controller.abort();
  };
  if (parent.aborted) controller.abort();
  else parent.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref();
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      parent.removeEventListener('abort', onAbort);
    },
  };
};

const missionStatusFor = (result: MissionTaskResult): MissionRecord['status'] => {
  if (result.status === 'completed') return 'running';
  return result.status;
};

const withoutRunState = (
  record: MissionRecord,
): Omit<MissionRecord, 'activeTaskId' | 'lastError'> => {
  const copy = { ...record };
  delete copy.activeTaskId;
  delete copy.lastError;
  return copy;
};

const resetTaskLifecycle = (task: MissionTask): MissionTask => {
  const copy = { ...task };
  delete copy.startedAt;
  delete copy.endedAt;
  delete copy.exitCode;
  delete copy.summary;
  delete copy.evidencePath;
  return copy;
};

/**
 * Runs a mission sequentially. One lock covers one process invocation; the caller still owns the
 * prompt/model, so no tool permission or host autonomy is inferred from mission approval.
 */
export class MissionRunner {
  private readonly clock: Clock;
  private readonly taskTimeoutMs: number;
  private readonly lockTtlMs: number;

  constructor(
    private readonly store: NodeMissionStore,
    private readonly executor: MissionExecutorPort,
    options: MissionRunnerOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
    this.taskTimeoutMs = bounded(options.taskTimeoutMs, DEFAULT_TASK_TIMEOUT_MS, 100, 60 * 60_000);
    this.lockTtlMs = bounded(options.lockTtlMs, DEFAULT_LOCK_TTL_MS, 1_000, 60 * 60_000);
  }

  private async transition(
    missionId: string,
    revision: number,
    updater: (record: MissionRecord) => MissionRecord,
  ): Promise<MissionRecord> {
    return this.store.transition(missionId, revision, updater);
  }

  private async assertRunnable(missionId: string): Promise<MissionRecord> {
    const record = await this.store.load(missionId);
    if (record.status === 'failed' || record.status === 'blocked') {
      throw new MissionError(
        'blocked',
        'mission has a failed or blocked task; rerun it explicitly before continuing',
      );
    }
    if (record.tasks.some((task) => task.status === 'failed' || task.status === 'blocked')) {
      throw new MissionError('blocked', 'mission has an unresolved failed or blocked task');
    }
    return record;
  }

  /**
   * A transition failure must not leave a mission permanently "running". This recovery write is
   * best effort: the original failure is still rethrown and a second failure cannot hide it.
   */
  private async settleRunningAfterError(missionId: string): Promise<void> {
    try {
      const current = await this.store.load(missionId);
      if (current.status !== 'running') return;
      const at = this.clock.now().toISOString();
      await this.transition(missionId, current.revision, (record) => ({
        ...withoutRunState(record),
        status: 'blocked',
        lastError: 'blocked',
        tasks: record.tasks.map((task) =>
          task.status === 'running'
            ? {
                ...task,
                status: 'blocked',
                endedAt: at,
                summary: 'mission run stopped unexpectedly',
              }
            : task,
        ),
      }));
    } catch {
      // The caller already receives the original error; recovery must not replace it.
    }
  }

  /**
   * The executor is a port and may ignore its signal; race the deadline so an uncooperative
   * adapter cannot hold the mission lock forever.
   */
  private async executeTask(
    signal: AbortSignal,
    input: Omit<Parameters<MissionExecutorPort['execute']>[0], 'signal'>,
  ): Promise<MissionTaskResult> {
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        reject(new Error('mission task signal aborted'));
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([this.executor.execute({ ...input, signal }), aborted]);
    } finally {
      if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
    }
  }

  private taskById(record: MissionRecord, taskId: string): MissionTask {
    const task = record.tasks.find((candidate) => candidate.id === taskId);
    if (task === undefined) throw new MissionError('not-found', 'mission task was not found');
    return task;
  }

  async run(missionId: string, options: MissionRunOptions = {}): Promise<MissionRunResult> {
    const isAborted = (): boolean => options.signal?.aborted === true;
    let record = await this.store.load(missionId);
    if (options.dryRun === true) {
      return {
        status: record.status,
        executedTaskIds: record.tasks
          .filter((task) => task.status === 'pending')
          .map((task) => task.id),
        view: missionStatusView(record),
        dryRun: true,
      };
    }
    if (record.status === 'completed') {
      return {
        status: 'completed',
        executedTaskIds: [],
        view: missionStatusView(record),
        dryRun: false,
      };
    }
    if (record.approvedAt === undefined) {
      throw new MissionError('blocked', 'mission must be approved before it can run');
    }
    await this.assertRunnable(missionId);
    if (isAborted()) throw abortError();

    const lock = await this.store.acquireLock(missionId, {
      ttlMs: this.lockTtlMs,
      clock: this.clock,
    });

    const executed: string[] = [];
    try {
      record = await this.store.load(missionId);
      if (record.status === 'completed') {
        return {
          status: 'completed',
          executedTaskIds: [],
          view: missionStatusView(record),
          dryRun: false,
        };
      }
      record = await this.assertRunnable(missionId);
      record = await this.transition(missionId, record.revision, (current) => ({
        ...withoutRunState(current),
        status: 'running',
      }));

      try {
        for (const queued of record.tasks) {
          if (queued.status === 'completed' || queued.status === 'skipped') continue;
          if (queued.status === 'failed' || queued.status === 'blocked') {
            throw new MissionError('blocked', 'mission has an unresolved failed or blocked task');
          }
          if (record.status !== 'running') break;
          if (isAborted()) {
            record = await this.transition(missionId, record.revision, (current) => ({
              ...withoutRunState(current),
              status: 'cancelled',
              lastError: 'cancelled',
            }));
            return {
              status: record.status,
              executedTaskIds: executed,
              view: missionStatusView(record),
              dryRun: false,
            };
          }

          const attempt = this.taskById(record, queued.id).attempts + 1;
          const startedAt = this.clock.now().toISOString();
          record = await this.transition(missionId, record.revision, (current) => ({
            ...withoutRunState(current),
            status: 'running',
            activeTaskId: queued.id,
            tasks: current.tasks.map((task) =>
              task.id === queued.id
                ? {
                    ...resetTaskLifecycle(task),
                    status: 'running',
                    attempts: attempt,
                    startedAt,
                  }
                : task,
            ),
          }));

          const timed = timedSignal(
            options.signal ?? new AbortController().signal,
            this.taskTimeoutMs,
          );
          let result: MissionTaskResult;
          let interrupted = false;
          let timedOut = false;
          try {
            result = missionTaskResultSchema.parse(
              await this.executeTask(timed.signal, {
                missionId,
                taskId: queued.id,
                attempt,
                prompt: queued.prompt,
                cwd: this.store.projectRoot,
              }),
            );
          } catch {
            interrupted = isAborted();
            timedOut = !interrupted && timed.timedOut();
            result = {
              status: interrupted || timedOut ? 'blocked' : 'failed',
              summary: interrupted
                ? 'mission task was cancelled'
                : timedOut
                  ? 'mission task timed out'
                  : 'mission task failed',
            };
          } finally {
            timed.cleanup();
          }

          const endedAt = this.clock.now().toISOString();
          const evidence = missionEvidenceSchema.parse({
            schemaVersion: 1,
            missionId,
            taskId: queued.id,
            attempt,
            status: result.status,
            startedAt,
            endedAt,
            ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
            ...(result.summary === undefined ? {} : { summary: result.summary }),
          });
          const evidencePath = await this.store.writeEvidence(
            missionId,
            queued.id,
            attempt,
            evidence,
          );
          const nextStatus = interrupted
            ? 'cancelled'
            : timedOut
              ? 'failed'
              : missionStatusFor(result);
          const lastError: MissionRecord['lastError'] = interrupted
            ? 'cancelled'
            : timedOut
              ? 'timeout'
              : result.status === 'failed'
                ? 'failed'
                : result.status === 'blocked'
                  ? 'blocked'
                  : undefined;
          record = await this.transition(missionId, record.revision, (current) => ({
            ...withoutRunState(current),
            status: nextStatus,
            ...(lastError === undefined ? {} : { lastError }),
            tasks: current.tasks.map((task) =>
              task.id === queued.id
                ? {
                    ...task,
                    status: interrupted ? 'blocked' : timedOut ? 'failed' : result.status,
                    endedAt,
                    ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
                    ...(result.summary === undefined ? {} : { summary: result.summary }),
                    evidencePath,
                  }
                : task,
            ),
          }));
          executed.push(queued.id);
          if (record.status !== 'running') break;
        }

        if (record.status === 'running') {
          const complete = record.tasks.every(
            (task) => task.status === 'completed' || task.status === 'skipped',
          );
          record = await this.transition(missionId, record.revision, (current) => ({
            ...withoutRunState(current),
            status: complete ? 'completed' : 'blocked',
            ...(complete ? {} : { lastError: 'blocked' as const }),
          }));
        }
        return {
          status: record.status,
          executedTaskIds: executed,
          view: missionStatusView(record),
          dryRun: false,
        };
      } catch (error) {
        await this.settleRunningAfterError(missionId);
        throw error;
      }
    } finally {
      await lock.release().catch(() => undefined);
    }
  }
}
