import { randomUUID } from 'node:crypto';

import {
  SCHEMA_VERSION,
  agentIdSchema,
  agentSpecSchema,
  sessionRefSchema,
  type AgentBackend,
  type AgentStatus,
  type EvidenceStatus,
  type Task,
  type TaskLease,
  type UtcTimestamp,
} from '../domain/index.js';
import { READ_ONLY_ROLES, findWriteTool, type FailureClass } from '../policy/index.js';
import {
  engineEventSchema,
  isPortError,
  nativeTaskEventSchema,
  nativeTaskRefSchema,
  nativeTaskSpecSchema,
  type EngineEvent,
  type EnginePort,
  type NativeTaskEvent,
  type NativeTaskPort,
  type NativeTaskSpec,
} from '../ports/index.js';
import { Scheduler, SchedulerError } from '../scheduler/index.js';
import { LeaseError, systemClock, type Clock } from '../state/index.js';

import { WorkerError } from './errors.js';
import { Mailbox } from './mailbox.js';
import {
  workerOutcomeResultSchema,
  workerPlanSchema,
  workerRecordSchema,
  type MailboxMessageDraft,
  type WorkerFailure,
  type WorkerHandle,
  type WorkerLane,
  type WorkerLease,
  type WorkerOutcome,
  type WorkerPlan,
  type WorkerRecord,
  type WorkerReport,
} from './types.js';

const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_TIMER_MS = 2_147_483_647;

export type WorkerPlanner = (task: Task) => WorkerPlan;

export interface WorkerRuntimeOptions {
  readonly scheduler: Scheduler;
  readonly engine: EnginePort;
  readonly nativeTasks: NativeTaskPort;
  readonly clock?: Clock;
  readonly runtimeId?: string;
  readonly newWorkerId?: () => string;
  readonly newMessageId?: () => string;
  readonly mailboxLimit?: number;
  readonly heartbeatIntervalMs?: number;
}

interface ResolvedOptions {
  readonly scheduler: Scheduler;
  readonly engine: EnginePort;
  readonly nativeTasks: NativeTaskPort;
  readonly clock: Clock;
  readonly runtimeId: string;
  readonly newWorkerId: () => string;
  readonly newMessageId: (() => string) | undefined;
  readonly mailboxLimit: number | undefined;
  readonly heartbeatIntervalMs: number;
}

interface MutableWorker {
  readonly runtimeId: string;
  readonly workerId: string;
  readonly runId: string;
  readonly taskId: string;
  readonly lane: WorkerLane;
  backend: AgentBackend;
  status: AgentStatus;
  lease: WorkerLease | undefined;
  handle: WorkerHandle | undefined;
  readonly createdAt: UtcTimestamp;
  updatedAt: UtcTimestamp;
  startedAt: UtcTimestamp | undefined;
  endedAt: UtcTimestamp | undefined;
  lastHeartbeatAt: UtcTimestamp | undefined;
  report: WorkerReport | undefined;
  failure: WorkerFailure | undefined;
  readonly controller: AbortController;
  finalized: boolean;
  outcome: WorkerOutcome | undefined;
  completion: Promise<WorkerOutcome> | undefined;
  settle: ((outcome: WorkerOutcome) => void) | undefined;
  interrupting: Promise<void> | undefined;
  lastMailboxHeartbeat: number;
  heartbeatTimer: NodeJS.Timeout | undefined;
  timeoutTimer: NodeJS.Timeout | undefined;
  timedOut: boolean;
}

interface EngineResult {
  readonly status: EvidenceStatus;
  readonly evidenceIds: readonly string[];
  readonly summary?: string;
}

const describeIssues = (issues: readonly { path: PropertyKey[]; message: string }[]): string => {
  const issue = issues[0];
  if (issue === undefined) return 'validation failed';
  const path = issue.path.map(String).join('.');
  return path.length === 0 ? issue.message : `${path}: ${issue.message}`;
};

const resolveOptions = (options: WorkerRuntimeOptions): ResolvedOptions => {
  const runtimeIdRaw = options.runtimeId ?? `rt-${randomUUID()}`;
  const runtimeId = agentIdSchema.safeParse(runtimeIdRaw);
  if (!runtimeId.success) {
    throw new WorkerError('invalid-input', 'runtimeId is not an agent id');
  }
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const leaseTtlMs = options.scheduler.options.leaseTtlMs;
  if (
    !Number.isInteger(heartbeatIntervalMs) ||
    heartbeatIntervalMs < 1 ||
    heartbeatIntervalMs >= leaseTtlMs
  ) {
    throw new WorkerError(
      'invalid-input',
      'heartbeatIntervalMs must be a positive integer below the scheduler lease TTL',
    );
  }
  return {
    scheduler: options.scheduler,
    engine: options.engine,
    nativeTasks: options.nativeTasks,
    clock: options.clock ?? systemClock,
    runtimeId: runtimeId.data,
    newWorkerId: options.newWorkerId ?? (() => `w-${randomUUID()}`),
    newMessageId: options.newMessageId,
    mailboxLimit: options.mailboxLimit,
    heartbeatIntervalMs,
  };
};

const sanitizeReason = (value: string): string => {
  let cleaned = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    cleaned += code < 32 || code === 127 ? ' ' : value.charAt(index);
  }
  const trimmed = cleaned.trim();
  return (trimmed.length === 0 ? 'worker stopped' : trimmed).slice(0, 500);
};

const isLeaseLoss = (error: unknown): boolean =>
  error instanceof LeaseError ||
  (error instanceof SchedulerError &&
    (error.code === 'lease-invalid' ||
      error.code === 'not-ready' ||
      error.code === 'state-invalid'));

const transportFailure = (error: unknown): FailureClass => {
  if (!isPortError(error)) return 'engine';
  if (error.code === 'aborted') return 'cancelled';
  if (error.code === 'state-conflict' || error.code === 'unknown-session') return 'unknown';
  return 'engine';
};

/** A blocked worker is not retried automatically: its external blocker needs reconciliation. */
const evidenceFailure = (status: EvidenceStatus): FailureClass =>
  status === 'fail' ? 'engine' : 'unknown';

/**
 * Selects the read-only native Task fast path only when the task declares no writes and its role
 * is read-only. Every writer, and every ambiguous task, needs an isolated engine session.
 */
export const selectWorkerLane = (task: Task): WorkerLane =>
  task.writePaths.length === 0 && READ_ONLY_ROLES.includes(task.role) ? 'native-task' : 'engine';

/**
 * Binds scheduler claims to one engine session or one native Task bridge. It owns the worker state
 * machine, the run mailbox, lease heartbeats and stale reaping. It never enumerates host processes
 * and only interrupts a handle recorded by this runtime instance.
 */
export class WorkerRuntime {
  private readonly options: ResolvedOptions;
  private readonly workers = new Map<string, MutableWorker>();
  private closed = false;

  /** The run mailbox is exposed read-only for leader integration and inspection. */
  readonly mailbox: Mailbox;

  constructor(options: WorkerRuntimeOptions) {
    this.options = resolveOptions(options);
    this.mailbox = new Mailbox({
      runId: this.options.scheduler.runId,
      clock: this.options.clock,
      ...(this.options.newMessageId === undefined
        ? {}
        : { newMessageId: this.options.newMessageId }),
      ...(this.options.mailboxLimit === undefined ? {} : { limit: this.options.mailboxLimit }),
    });
  }

  get runId(): string {
    return this.options.scheduler.runId;
  }

  get runtimeId(): string {
    return this.options.runtimeId;
  }

  /** Claims and launches at most one worker; returns null when no task can be claimed. */
  async dispatch(planFor: WorkerPlanner): Promise<WorkerRecord | null> {
    this.assertOpen();
    if (this.mailbox.remaining() < 4) {
      throw new WorkerError(
        'mailbox-full',
        'mailbox has no room for an assign, acknowledgement, heartbeat and terminal message',
      );
    }
    const workerId = this.nextWorkerId();
    const claim = this.options.scheduler.claimNext(workerId);
    if (claim === null) return null;
    const { task, lease } = claim;

    let plan: WorkerPlan;
    try {
      const parsed = workerPlanSchema.safeParse(planFor(this.cloneTask(task)));
      if (!parsed.success) {
        throw new WorkerError(
          'invalid-input',
          `worker plan is invalid (${describeIssues(parsed.error.issues)})`,
          { workerId },
        );
      }
      plan = parsed.data;
      this.assertPlanForTask(task, plan, workerId);
    } catch (error) {
      this.releaseQuietly(task.id, workerId, lease.fencingToken);
      throw error;
    }

    const entry = this.createEntry(workerId, task, plan, lease);
    this.workers.set(workerId, entry);
    try {
      this.sendAssign(entry, lease);
    } catch (error) {
      this.workers.delete(workerId);
      this.releaseQuietly(task.id, workerId, lease.fencingToken);
      throw error;
    }

    let handle: WorkerHandle;
    try {
      handle = await this.launch(entry, task, plan);
    } catch (error) {
      this.releaseQuietly(task.id, workerId, lease.fencingToken);
      this.finishWithoutHandle(entry, 'worker transport could not start');
      throw error instanceof WorkerError
        ? error
        : new WorkerError('launch-failed', 'worker transport could not start', {
            workerId,
            cause: error,
          });
    }
    entry.handle = handle;
    if (entry.finalized) {
      await this.interruptQuietly(entry);
      return this.toRecord(entry);
    }

    try {
      this.sendAck(entry, lease);
    } catch (error) {
      await this.interruptQuietly(entry);
      this.releaseQuietly(task.id, workerId, lease.fencingToken);
      this.finishWithoutHandle(entry, 'assignment could not be acknowledged');
      throw error;
    }

    let running: Task;
    try {
      running = this.options.scheduler.start(task.id, workerId, lease.fencingToken);
    } catch (error) {
      await this.interruptQuietly(entry);
      this.releaseQuietly(task.id, workerId, lease.fencingToken);
      if (this.isFinalized(entry)) return this.toRecord(entry);
      this.finishWithoutHandle(entry, 'the task could not be started');
      throw error;
    }
    const runningLease = running.lease;
    if (runningLease === undefined) {
      this.finishWithoutHandle(entry, 'the started task has no lease');
      throw new WorkerError('state-invalid', 'the started task has no lease', { workerId });
    }

    const startedAt = this.nowIso();
    entry.lease = { fencingToken: runningLease.fencingToken, expiresAt: runningLease.expiresAt };
    entry.status = 'started';
    entry.startedAt = startedAt;
    entry.updatedAt = startedAt;
    entry.lastHeartbeatAt = startedAt;
    this.startHeartbeat(entry);

    const settled = new Promise<WorkerOutcome>((resolve) => {
      entry.settle = resolve;
    });
    const timeout = this.timeoutOutcome(entry, plan.timeoutMs);
    const pump = this.pump(entry, handle).catch((error: unknown) =>
      this.finalizeUnexpected(entry, error),
    );
    entry.completion = Promise.race([pump, timeout, settled]);
    return this.toRecord(entry);
  }

  /** Renews a worker lease and records a mailbox heartbeat. */
  heartbeat(workerId: string): WorkerRecord {
    const entry = this.requireActive(workerId);
    this.renewLease(entry, false);
    return this.toRecord(entry);
  }

  /** Waits for the worker's terminal outcome. Only workers owned by this runtime are visible. */
  async wait(workerId: string): Promise<WorkerOutcome> {
    const entry = this.requireOwned(workerId);
    if (entry.completion !== undefined) {
      const outcome = await entry.completion;
      await this.awaitInterruption(entry);
      return outcome;
    }
    if (entry.outcome !== undefined) {
      await this.awaitInterruption(entry);
      return entry.outcome;
    }
    throw new WorkerError('state-invalid', 'the worker has no completion record', { workerId });
  }

  /**
   * Stops a worker owned by this runtime. A lease that was never started is released without
   * consuming an attempt; a running task becomes a terminal cancellation.
   */
  async stop(workerId: string, reason = 'worker was stopped'): Promise<WorkerOutcome> {
    const entry = this.requireOwned(workerId);
    if (entry.finalized) {
      if (entry.interrupting !== undefined) await entry.interrupting;
      return entry.outcome ?? this.staleOutcome(entry, 'the worker was already finalized', false);
    }
    const token = entry.lease?.fencingToken;
    if (token === undefined) {
      return this.awaitStale(entry, 'the task lease was missing before the stop');
    }
    const task = this.findTask(entry.taskId);
    if (task === undefined) {
      return this.awaitStale(entry, 'the task was missing before the stop');
    }
    try {
      if (task.status === 'leased') {
        this.options.scheduler.release(entry.taskId, workerId, token);
      } else if (task.status === 'running') {
        this.options.scheduler.fail(entry.taskId, workerId, token, 'cancelled');
      } else {
        return await this.awaitStale(entry, 'the task was already reclaimed before the stop');
      }
    } catch (error) {
      if (isLeaseLoss(error)) {
        return this.awaitStale(entry, 'the task lease was lost before the stop');
      }
      throw error;
    }

    const at = this.nowIso();
    const safeReason = sanitizeReason(reason);
    entry.failure = { failure: 'cancelled', reason: safeReason, at };
    entry.updatedAt = at;
    entry.endedAt = at;
    const recorded = this.tryRecord({
      type: 'stop',
      from: 'leader',
      to: workerId,
      workerId,
      reason: safeReason,
      at,
    });
    const outcome = this.finish(entry, 'stopped', {
      failure: 'cancelled',
      reason: safeReason,
      mailboxRecorded: recorded,
    });
    entry.interrupting = this.interruptQuietly(entry);
    await entry.interrupting;
    return outcome;
  }

  /**
   * Reconciles scheduler leases and reaps every worker whose task is no longer leased to it.
   * Reaping interrupts only the handle this runtime recorded for that worker.
   */
  async reap(): Promise<readonly string[]> {
    this.options.scheduler.reconcile();
    const reaped: string[] = [];
    for (const entry of this.sortedEntries()) {
      if (entry.finalized) continue;
      const task = this.findTask(entry.taskId);
      if (task !== undefined && task.status === 'completed') continue;
      const lease = task?.lease;
      const active =
        lease !== undefined &&
        lease.owner === entry.workerId &&
        lease.fencingToken === entry.lease?.fencingToken;
      if (active) continue;
      this.markStale(entry, 'the task lease expired or was reassigned');
      reaped.push(entry.workerId);
    }
    await Promise.all(
      reaped.map((workerId) => this.workers.get(workerId)?.interrupting ?? Promise.resolve()),
    );
    return reaped.sort();
  }

  /** Stops every active worker owned by this runtime, then closes dispatch. */
  async close(reason = 'worker runtime closed'): Promise<readonly WorkerOutcome[]> {
    this.closed = true;
    const outcomes: WorkerOutcome[] = [];
    for (const entry of this.sortedEntries()) {
      if (entry.finalized) continue;
      outcomes.push(await this.stop(entry.workerId, reason));
    }
    return outcomes;
  }

  records(): readonly WorkerRecord[] {
    return this.sortedEntries().map((entry) => this.toRecord(entry));
  }

  record(workerId: string): WorkerRecord {
    return this.toRecord(this.requireOwned(workerId));
  }

  private async launch(entry: MutableWorker, task: Task, plan: WorkerPlan): Promise<WorkerHandle> {
    if (plan.lane === 'engine') {
      const spec = agentSpecSchema.parse({
        role: task.role,
        cwd: plan.cwd,
        allowedTools: plan.allowedTools,
        ...(plan.modelId === undefined ? {} : { modelId: plan.modelId }),
        ...(plan.autonomy === undefined ? {} : { autonomy: plan.autonomy }),
        ...(plan.effort === undefined ? {} : { effort: plan.effort }),
        timeoutMs: plan.timeoutMs,
        taskId: task.id,
        promptRef: plan.promptRef,
      });
      const raw = await this.options.engine.start(spec, entry.controller.signal);
      const parsed = sessionRefSchema.safeParse(raw);
      if (!parsed.success) {
        throw new WorkerError('state-invalid', 'engine returned an invalid session reference', {
          workerId: entry.workerId,
        });
      }
      if (parsed.data.backend !== this.options.engine.backend) {
        throw new WorkerError('state-invalid', 'engine returned a session for another backend', {
          workerId: entry.workerId,
        });
      }
      entry.backend = parsed.data.backend;
      return { kind: 'engine', session: parsed.data };
    }

    const spec: NativeTaskSpec = nativeTaskSpecSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      runId: entry.runId,
      taskId: entry.taskId,
      role: task.role,
      cwd: plan.cwd,
      allowedTools: plan.allowedTools,
      timeoutMs: plan.timeoutMs,
      promptRef: plan.promptRef,
      policy: 'read-only',
    });
    const raw = await this.options.nativeTasks.launch(spec, entry.controller.signal);
    const parsed = nativeTaskRefSchema.safeParse(raw);
    if (!parsed.success) {
      throw new WorkerError('state-invalid', 'native Task bridge returned an invalid handle', {
        workerId: entry.workerId,
      });
    }
    if (parsed.data.runId !== entry.runId || parsed.data.taskId !== entry.taskId) {
      throw new WorkerError('state-invalid', 'native Task handle belongs to another assignment', {
        workerId: entry.workerId,
      });
    }
    entry.backend = 'native-task';
    return { kind: 'native-task', task: parsed.data };
  }

  private async pump(entry: MutableWorker, handle: WorkerHandle): Promise<WorkerOutcome> {
    let result: EngineResult | undefined;
    let failure: { readonly failure: FailureClass; readonly reason: string } | undefined;
    try {
      const stream =
        handle.kind === 'engine'
          ? this.options.engine.events(handle.session, entry.controller.signal)
          : this.options.nativeTasks.events(handle.task, entry.controller.signal);
      for await (const raw of stream) {
        if (entry.finalized) return this.requireOutcome(entry);
        if (!this.noteActivity(entry)) {
          return this.markStale(entry, 'the worker lease could not be renewed');
        }
        if (handle.kind === 'engine') {
          const parsed = engineEventSchema.safeParse(raw);
          if (!parsed.success) {
            failure ??= { failure: 'engine', reason: 'engine emitted an invalid event' };
            break;
          }
          const event: EngineEvent = parsed.data;
          if (event.type === 'result') {
            result = { status: event.status, evidenceIds: [] };
          } else if (event.type === 'error') {
            failure ??= {
              failure: event.retryable ? 'engine' : 'unknown',
              reason: event.message,
            };
          } else if (event.type === 'session' && event.status === 'cancelled') {
            failure ??= { failure: 'cancelled', reason: 'the session was cancelled' };
          }
        } else {
          const parsed = nativeTaskEventSchema.safeParse(raw);
          if (!parsed.success) {
            failure ??= { failure: 'engine', reason: 'native Task emitted an invalid event' };
            break;
          }
          const event: NativeTaskEvent = parsed.data;
          if (event.type === 'result') {
            result = {
              status: event.status,
              evidenceIds: event.evidenceIds,
              ...(event.summary === undefined ? {} : { summary: event.summary }),
            };
          } else if (event.type === 'error') {
            failure ??= {
              failure: event.retryable ? 'engine' : 'unknown',
              reason: event.message,
            };
          }
        }
      }
    } catch (error) {
      if (entry.finalized) return this.requireOutcome(entry);
      if (entry.timedOut) {
        return this.finalizeFailure(entry, 'timeout', 'the worker exceeded its timeout', true);
      }
      return this.finalizeFailure(
        entry,
        transportFailure(error),
        'the worker transport ended before a result',
        true,
      );
    }

    if (entry.finalized) return this.requireOutcome(entry);
    if (result !== undefined) {
      if (result.status === 'pass') {
        return this.finalizeSuccess(entry, result.evidenceIds, result.summary);
      }
      return this.finalizeFailure(
        entry,
        evidenceFailure(result.status),
        `the worker reported ${result.status}`,
      );
    }
    if (failure !== undefined) {
      return this.finalizeFailure(entry, failure.failure, failure.reason, true);
    }
    return this.finalizeFailure(entry, 'unknown', 'the worker ended without a result', true);
  }

  /** Renews the lease for an event and records a coalesced mailbox heartbeat. */
  private noteActivity(entry: MutableWorker): boolean {
    if (entry.finalized) return false;
    try {
      this.renewLease(entry, true);
      return true;
    } catch {
      return false;
    }
  }

  private renewLease(entry: MutableWorker, coalesceMailbox: boolean): WorkerLease {
    const token = entry.lease?.fencingToken;
    if (token === undefined) {
      throw new WorkerError('state-invalid', 'a worker without a lease cannot heartbeat', {
        workerId: entry.workerId,
      });
    }
    const task = this.options.scheduler.heartbeat(entry.taskId, entry.workerId, token);
    if (task.lease === undefined) {
      throw new WorkerError('state-invalid', 'heartbeat returned no lease', {
        workerId: entry.workerId,
      });
    }
    const at = this.nowIso();
    const lease: WorkerLease = {
      fencingToken: task.lease.fencingToken,
      expiresAt: task.lease.expiresAt,
    };
    entry.lease = lease;
    entry.status = entry.status === 'started' ? 'working' : entry.status;
    entry.lastHeartbeatAt = at;
    entry.updatedAt = at;
    const now = Date.parse(at);
    if (!coalesceMailbox || now - entry.lastMailboxHeartbeat >= this.options.heartbeatIntervalMs) {
      entry.lastMailboxHeartbeat = now;
      this.tryRecord({
        type: 'heartbeat',
        from: entry.workerId,
        to: 'leader',
        workerId: entry.workerId,
        taskId: entry.taskId,
        fencingToken: lease.fencingToken,
        expiresAt: lease.expiresAt,
        at,
      });
    }
    return lease;
  }

  private finalizeSuccess(
    entry: MutableWorker,
    evidenceIds: readonly string[],
    summary: string | undefined,
  ): WorkerOutcome {
    if (entry.finalized) return this.requireOutcome(entry);
    const token = entry.lease?.fencingToken;
    if (token === undefined) return this.markStale(entry, 'the task lease was lost before report');
    const at = this.nowIso();
    const safeSummary = summary === undefined ? undefined : sanitizeReason(summary);
    try {
      this.options.scheduler.report(entry.taskId, entry.workerId, token, [...evidenceIds]);
    } catch (error) {
      if (isLeaseLoss(error)) {
        return this.markStale(entry, 'the task lease was lost before the report');
      }
      return this.finalizeFailure(entry, 'unknown', 'the worker report could not be recorded');
    }
    entry.report = {
      status: 'pass',
      evidenceIds: [...evidenceIds],
      ...(safeSummary === undefined ? {} : { summary: safeSummary }),
      at,
    };
    entry.updatedAt = at;
    entry.status = 'reported';
    const recorded = this.tryRecord({
      type: 'report',
      from: entry.workerId,
      to: 'leader',
      workerId: entry.workerId,
      taskId: entry.taskId,
      status: 'pass',
      evidenceIds: [...evidenceIds],
      ...(safeSummary === undefined ? {} : { summary: safeSummary }),
      at,
    });
    return this.finish(entry, 'reported', {
      reason: 'the worker reported a passing result for leader validation',
      mailboxRecorded: recorded,
    });
  }

  private finalizeFailure(
    entry: MutableWorker,
    failure: FailureClass,
    rawReason: string,
    interrupt = false,
  ): WorkerOutcome {
    if (entry.finalized) return this.requireOutcome(entry);
    if (interrupt && entry.interrupting === undefined) {
      entry.interrupting = this.interruptQuietly(entry);
    }
    const token = entry.lease?.fencingToken;
    if (token === undefined) {
      return this.markStale(entry, 'the task lease was lost before the failure');
    }
    const at = this.nowIso();
    const reason = sanitizeReason(rawReason);
    let retry: boolean;
    let reportedReason: string;
    try {
      const result = this.options.scheduler.fail(entry.taskId, entry.workerId, token, failure);
      retry = result.retry;
      reportedReason = sanitizeReason(result.reason);
    } catch (error) {
      if (isLeaseLoss(error)) {
        return this.markStale(entry, 'the task lease was lost before the failure');
      }
      return this.markStale(entry, 'the task failure could not be recorded');
    }
    entry.failure = { failure, reason, at };
    entry.updatedAt = at;
    const recorded = this.tryRecord({
      type: 'block',
      from: entry.workerId,
      to: 'leader',
      workerId: entry.workerId,
      taskId: entry.taskId,
      failure,
      reason: reportedReason,
      at,
    });
    return this.finish(entry, 'failed', {
      failure,
      reason: reportedReason,
      retry,
      mailboxRecorded: recorded,
    });
  }

  private finalizeUnexpected(entry: MutableWorker, error: unknown): WorkerOutcome {
    if (entry.finalized) return this.requireOutcome(entry);
    if (entry.timedOut) {
      return this.finalizeFailure(entry, 'timeout', 'the worker exceeded its timeout', true);
    }
    if (entry.controller.signal.aborted) {
      return this.finalizeFailure(entry, 'cancelled', 'the worker was cancelled', true);
    }
    return this.finalizeFailure(
      entry,
      transportFailure(error),
      'the worker ended with an unexpected error',
      true,
    );
  }

  private markStale(entry: MutableWorker, rawReason: string): WorkerOutcome {
    if (entry.finalized) return this.requireOutcome(entry);
    const at = this.nowIso();
    const reason = sanitizeReason(rawReason);
    entry.updatedAt = at;
    entry.endedAt = at;
    const recorded = this.tryRecord({
      type: 'stop',
      from: 'leader',
      to: entry.workerId,
      workerId: entry.workerId,
      reason,
      at,
    });
    const outcome = this.finish(entry, 'stale', {
      reason,
      mailboxRecorded: recorded,
    });
    entry.interrupting ??= this.interruptOwned(entry).catch(() => {
      if (entry.status === 'stale') entry.status = 'orphaned';
    });
    return outcome;
  }

  private async awaitStale(entry: MutableWorker, reason: string): Promise<WorkerOutcome> {
    const outcome = this.markStale(entry, reason);
    await this.awaitInterruption(entry);
    return outcome;
  }

  private async awaitInterruption(entry: MutableWorker): Promise<void> {
    if (entry.interrupting !== undefined) await entry.interrupting;
  }

  private finish(
    entry: MutableWorker,
    status: 'reported' | 'failed' | 'stopped' | 'stale',
    details: {
      readonly failure?: FailureClass;
      readonly reason?: string;
      readonly retry?: boolean;
      readonly mailboxRecorded: boolean;
    },
  ): WorkerOutcome {
    const at = this.nowIso();
    entry.endedAt ??= at;
    entry.updatedAt = at;
    entry.finalized = true;
    entry.outcome ??= this.buildOutcome(entry, status, details);
    if (entry.status !== 'orphaned') {
      entry.status = status === 'failed' ? 'stopped' : status;
    }
    this.clearTimers(entry);
    entry.controller.abort();
    entry.settle?.(entry.outcome);
    return entry.outcome;
  }

  private buildOutcome(
    entry: MutableWorker,
    status: 'reported' | 'failed' | 'stopped' | 'stale',
    details: {
      readonly failure?: FailureClass;
      readonly reason?: string;
      readonly retry?: boolean;
      readonly mailboxRecorded: boolean;
    },
  ): WorkerOutcome {
    return workerOutcomeResultSchema.parse({
      workerId: entry.workerId,
      taskId: entry.taskId,
      status,
      ...(details.failure === undefined ? {} : { failure: details.failure }),
      ...(details.reason === undefined ? {} : { reason: sanitizeReason(details.reason) }),
      ...(details.retry === undefined ? {} : { retry: details.retry }),
      mailboxRecorded: details.mailboxRecorded,
    });
  }

  private staleOutcome(entry: MutableWorker, reason: string, recorded: boolean): WorkerOutcome {
    return this.buildOutcome(entry, 'stale', {
      reason,
      mailboxRecorded: recorded,
    });
  }

  private async interruptOwned(entry: MutableWorker): Promise<void> {
    if (entry.runtimeId !== this.options.runtimeId) {
      throw new WorkerError('not-owner', 'the worker belongs to another runtime', {
        workerId: entry.workerId,
      });
    }
    const handle = entry.handle;
    if (handle === undefined) return;
    if (handle.kind === 'engine') {
      if (handle.session.backend !== this.options.engine.backend) {
        throw new WorkerError('not-owner', 'the session belongs to another engine', {
          workerId: entry.workerId,
        });
      }
      await this.options.engine.interrupt(handle.session);
      return;
    }
    await this.options.nativeTasks.stop(handle.task);
  }

  /**
   * Reads the mutable flag through a call so control-flow narrowing does not hide a stop that
   * completed while an awaited launch or interrupt was in flight.
   */
  private isFinalized(entry: MutableWorker): boolean {
    return entry.finalized;
  }

  private async interruptQuietly(entry: MutableWorker): Promise<void> {
    try {
      await this.interruptOwned(entry);
    } catch {
      entry.status = 'orphaned';
    }
  }

  private timeoutOutcome(entry: MutableWorker, timeoutMs: number): Promise<WorkerOutcome> {
    return new Promise<WorkerOutcome>((resolve) => {
      const delay = Math.min(timeoutMs, MAX_TIMER_MS);
      entry.timeoutTimer = setTimeout(() => {
        entry.timedOut = true;
        entry.controller.abort();
        resolve(this.finalizeFailure(entry, 'timeout', 'the worker exceeded its timeout', true));
      }, delay);
    });
  }

  private startHeartbeat(entry: MutableWorker): void {
    entry.heartbeatTimer = setInterval(() => {
      try {
        this.heartbeat(entry.workerId);
      } catch {
        this.markStale(entry, 'the worker lease could not be renewed');
      }
    }, this.options.heartbeatIntervalMs);
    entry.heartbeatTimer.unref();
  }

  private clearTimers(entry: MutableWorker): void {
    if (entry.heartbeatTimer !== undefined) {
      clearInterval(entry.heartbeatTimer);
      entry.heartbeatTimer = undefined;
    }
    if (entry.timeoutTimer !== undefined) {
      clearTimeout(entry.timeoutTimer);
      entry.timeoutTimer = undefined;
    }
  }

  private finishWithoutHandle(entry: MutableWorker, reason: string): void {
    if (entry.finalized) return;
    const at = this.nowIso();
    entry.updatedAt = at;
    entry.endedAt = at;
    entry.failure = { failure: 'engine', reason: sanitizeReason(reason), at };
    const recorded = this.tryRecord({
      type: 'stop',
      from: 'leader',
      to: entry.workerId,
      workerId: entry.workerId,
      reason,
      at,
    });
    this.finish(entry, 'failed', {
      failure: 'engine',
      reason,
      mailboxRecorded: recorded,
    });
  }

  private createEntry(
    workerId: string,
    task: Task,
    plan: WorkerPlan,
    lease: TaskLease,
  ): MutableWorker {
    const createdAt = this.nowIso();
    return {
      runtimeId: this.options.runtimeId,
      workerId,
      runId: this.options.scheduler.runId,
      taskId: task.id,
      lane: plan.lane,
      backend: plan.lane === 'engine' ? this.options.engine.backend : 'native-task',
      status: 'created',
      lease: { fencingToken: lease.fencingToken, expiresAt: lease.expiresAt },
      handle: undefined,
      createdAt,
      updatedAt: createdAt,
      startedAt: undefined,
      endedAt: undefined,
      lastHeartbeatAt: undefined,
      report: undefined,
      failure: undefined,
      controller: new AbortController(),
      finalized: false,
      outcome: undefined,
      completion: undefined,
      settle: undefined,
      interrupting: undefined,
      lastMailboxHeartbeat: 0,
      heartbeatTimer: undefined,
      timeoutTimer: undefined,
      timedOut: false,
    };
  }

  private sendAssign(entry: MutableWorker, lease: TaskLease): void {
    this.mailbox.send({
      type: 'assign',
      from: 'leader',
      to: entry.workerId,
      workerId: entry.workerId,
      taskId: entry.taskId,
      lane: entry.lane,
      fencingToken: lease.fencingToken,
      at: this.nowIso(),
    });
  }

  private sendAck(entry: MutableWorker, lease: TaskLease): void {
    this.mailbox.send({
      type: 'ack',
      from: entry.workerId,
      to: 'leader',
      workerId: entry.workerId,
      taskId: entry.taskId,
      fencingToken: lease.fencingToken,
      at: this.nowIso(),
    });
  }

  private tryRecord(draft: MailboxMessageDraft): boolean {
    try {
      this.mailbox.send(draft);
      return true;
    } catch {
      return false;
    }
  }

  private assertPlanForTask(task: Task, plan: WorkerPlan, workerId: string): void {
    if (READ_ONLY_ROLES.includes(task.role) && task.writePaths.length > 0) {
      throw new WorkerError('lane-rejected', 'a read-only role cannot declare write paths', {
        workerId,
      });
    }
    if (plan.lane === 'native-task' && selectWorkerLane(task) !== 'native-task') {
      throw new WorkerError(
        'lane-rejected',
        'a native Task lane requires a read-only role and no write paths',
        { workerId },
      );
    }
    if (READ_ONLY_ROLES.includes(task.role)) {
      const writeTool = findWriteTool(plan.allowedTools);
      if (writeTool !== undefined) {
        throw new WorkerError('lane-rejected', `a read-only role must not receive ${writeTool}`, {
          workerId,
        });
      }
    }
  }

  private requireOwned(workerId: string): MutableWorker {
    const entry = this.workers.get(workerId);
    if (entry === undefined) {
      throw new WorkerError('unknown-worker', 'the worker is not owned by this runtime', {
        workerId,
      });
    }
    if (entry.runtimeId !== this.options.runtimeId) {
      throw new WorkerError('not-owner', 'the worker belongs to another runtime', { workerId });
    }
    return entry;
  }

  private requireActive(workerId: string): MutableWorker {
    const entry = this.requireOwned(workerId);
    if (entry.finalized) {
      throw new WorkerError('stale-worker', 'the worker has already finished', { workerId });
    }
    return entry;
  }

  private requireOutcome(entry: MutableWorker): WorkerOutcome {
    if (entry.outcome === undefined) {
      throw new WorkerError('state-invalid', 'the worker has no outcome', {
        workerId: entry.workerId,
      });
    }
    return entry.outcome;
  }

  private releaseQuietly(taskId: string, owner: string, fencingToken: number): void {
    try {
      this.options.scheduler.release(taskId, owner, fencingToken);
    } catch {
      // The lease may already be expired or consumed; reconciliation owns that state.
    }
  }

  private findTask(taskId: string): Task | undefined {
    return this.options.scheduler.tasksInOrder().find((task) => task.id === taskId);
  }

  private cloneTask(task: Task): Task {
    return {
      ...task,
      dependencies: [...task.dependencies],
      writePaths: [...task.writePaths],
      acceptanceCriteria: [...task.acceptanceCriteria],
      evidenceIds: [...task.evidenceIds],
      ...(task.lease === undefined
        ? {}
        : {
            lease: {
              owner: task.lease.owner,
              fencingToken: task.lease.fencingToken,
              expiresAt: task.lease.expiresAt,
            },
          }),
    };
  }

  private toRecord(entry: MutableWorker): WorkerRecord {
    return workerRecordSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      runtimeId: entry.runtimeId,
      workerId: entry.workerId,
      runId: entry.runId,
      taskId: entry.taskId,
      lane: entry.lane,
      backend: entry.backend,
      status: entry.status,
      ...(entry.lease === undefined ? {} : { lease: { ...entry.lease } }),
      ...(entry.handle === undefined ? {} : { handle: this.cloneHandle(entry.handle) }),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      ...(entry.startedAt === undefined ? {} : { startedAt: entry.startedAt }),
      ...(entry.endedAt === undefined ? {} : { endedAt: entry.endedAt }),
      ...(entry.lastHeartbeatAt === undefined ? {} : { lastHeartbeatAt: entry.lastHeartbeatAt }),
      ...(entry.report === undefined ? {} : { report: { ...entry.report } }),
      ...(entry.failure === undefined ? {} : { failure: { ...entry.failure } }),
    });
  }

  private cloneHandle(handle: WorkerHandle): WorkerHandle {
    if (handle.kind === 'engine') {
      return { kind: 'engine', session: { ...handle.session } };
    }
    return { kind: 'native-task', task: { ...handle.task } };
  }

  private sortedEntries(): readonly MutableWorker[] {
    return [...this.workers.values()].sort((left, right) =>
      left.workerId < right.workerId ? -1 : left.workerId > right.workerId ? 1 : 0,
    );
  }

  private nextWorkerId(): string {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const parsed = agentIdSchema.safeParse(this.options.newWorkerId());
      if (!parsed.success) {
        throw new WorkerError('invalid-input', 'generated worker id is not an agent id');
      }
      if (parsed.data === 'leader') continue;
      if (!this.workers.has(parsed.data)) return parsed.data;
    }
    throw new WorkerError('invalid-input', 'could not allocate a unique worker id');
  }

  private nowIso(): UtcTimestamp {
    const now = this.options.clock.now();
    if (!Number.isFinite(now.getTime())) {
      throw new WorkerError('invalid-input', 'clock returned an invalid instant');
    }
    return now.toISOString();
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new WorkerError('runtime-closed', 'the worker runtime is closed');
    }
  }
}
