import { z, ZodError } from 'zod';

import {
  ACTIVE_TASK_STATUSES,
  FINISHED_TASK_STATUSES,
  SCHEMA_VERSION,
  agentIdSchema,
  assertAcyclicDependencies,
  compareOpaqueIds,
  DomainError,
  evidenceIdSchema,
  type Task,
  type TaskLease,
  taskIdSchema,
  taskSchema,
} from '../domain/index.js';
import { classifyFailure, type FailureClass } from '../policy/index.js';
import { assertLeaseValid, isLeaseExpired, LeaseError, nextTaskLease } from '../state/index.js';
import { systemClock, type Clock } from '../state/clock.js';
import { SchedulerError } from './errors.js';
import {
  schedulerFailureClassSchema,
  schedulerFailureSchema,
  schedulerOptionsSchema,
  schedulerStateSchema,
  type SchedulerClaimResult,
  type SchedulerConfig,
  type SchedulerEnvironment,
  type SchedulerFailResult,
  type SchedulerFailure,
  type SchedulerFailureClass,
  type SchedulerOptions,
  type SchedulerOptionsInput,
  type SchedulerState,
  type SchedulerStats,
} from './types.js';

const MAX_TASKS = 64;
const ACTIVE_STATUSES = new Set<string>(ACTIVE_TASK_STATUSES);
const FAILED_DEPENDENCY_STATUSES = new Set(['blocked', 'cancelled', 'failed', 'superseded']);
const FINISHED_STATUSES = new Set<string>(FINISHED_TASK_STATUSES);
const RUNTIME_STARTED_STATUSES = new Set(['running', 'reported', 'validating']);

const tasksSchema = z.array(taskSchema).min(1).max(MAX_TASKS);
const MAX_EVIDENCE_IDS = 256;
const evidenceIdsSchema = z.array(evidenceIdSchema).max(MAX_EVIDENCE_IDS);

const describeIssues = (issues: readonly { path: PropertyKey[]; message: string }[]): string => {
  const issue = issues[0];
  if (issue === undefined) return 'validation failed';
  const path = issue.path.map(String).join('.');
  return path.length === 0 ? issue.message : `${path}: ${issue.message}`;
};

const invalidInput = (message: string): SchedulerError =>
  new SchedulerError('invalid-input', message);

const mergeEvidence = (current: readonly string[], added: readonly string[]): string[] => {
  const merged = [...new Set([...current, ...added])];
  if (merged.length > MAX_EVIDENCE_IDS) {
    throw invalidInput(`merged evidence ids exceed the ${String(MAX_EVIDENCE_IDS)} id limit`);
  }
  return merged;
};

const parseOptions = (raw: unknown): SchedulerOptions => {
  const parsed = schedulerOptionsSchema.safeParse(raw);
  if (!parsed.success) throw invalidInput(describeIssues(parsed.error.issues));
  return parsed.data;
};

const cloneLease = (lease: TaskLease): TaskLease => ({ ...lease });

const cloneTask = (task: Task): Task => ({
  ...task,
  dependencies: [...task.dependencies],
  writePaths: [...task.writePaths],
  acceptanceCriteria: [...task.acceptanceCriteria],
  evidenceIds: [...task.evidenceIds],
  ...(task.lease === undefined ? {} : { lease: cloneLease(task.lease) }),
});

const compareIds = compareOpaqueIds;

const latestTaskUpdate = (tasks: readonly Task[]): number =>
  tasks.reduce((latest, task) => Math.max(latest, Date.parse(task.updatedAt)), 0);

const sortReady = (tasks: readonly Task[]): Task[] =>
  [...tasks]
    .filter((task) => task.status === 'ready')
    .sort((left, right) => right.priority - left.priority || compareIds(left.id, right.id));

const normalizePath = (platform: NodeJS.Platform, value: string): string => {
  const normalized = value.replaceAll('\\', '/');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
};

const pathOverlaps = (platform: NodeJS.Platform, left: string, right: string): boolean => {
  const a = normalizePath(platform, left).split('/');
  const b = normalizePath(platform, right).split('/');
  const common = Math.min(a.length, b.length);
  for (let index = 0; index < common; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
};

const writeScopesConflict = (platform: NodeJS.Platform, left: Task, right: Task): boolean => {
  if (left.writePaths.length === 0 || right.writePaths.length === 0) return false;
  return left.writePaths.some((leftPath) =>
    right.writePaths.some((rightPath) => pathOverlaps(platform, leftPath, rightPath)),
  );
};

const assertTaskSet = (tasks: readonly Task[]): string => {
  const first = tasks[0];
  if (first === undefined) throw invalidInput('scheduler needs at least one task');
  const runId = first.runId;
  for (const task of tasks) {
    if (task.runId !== runId) {
      throw invalidInput('all scheduled tasks must belong to the same run');
    }
  }
  try {
    assertAcyclicDependencies(tasks);
  } catch (cause) {
    if (cause instanceof DomainError) throw invalidInput(cause.message);
    throw cause;
  }
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) {
    if (task.status !== 'ready' && !ACTIVE_STATUSES.has(task.status)) continue;
    const incomplete = task.dependencies.filter(
      (dependencyId) => byId.get(dependencyId)?.status !== 'completed',
    );
    if (incomplete.length > 0) {
      throw new SchedulerError(
        'state-invalid',
        'a ready or active task has incomplete dependencies',
        { taskId: task.id },
      );
    }
  }
  return runId;
};

const assertTaskConsistency = (task: Task): void => {
  const active = ACTIVE_STATUSES.has(task.status);
  if (active && task.lease === undefined) {
    throw new SchedulerError('state-invalid', 'an active task must carry a lease', {
      taskId: task.id,
    });
  }
  if (!active && task.lease !== undefined) {
    throw new SchedulerError('state-invalid', 'a non-active task must not carry a lease', {
      taskId: task.id,
    });
  }
  if (RUNTIME_STARTED_STATUSES.has(task.status) && task.attempts === 0) {
    throw new SchedulerError('state-invalid', 'a started task must have used an attempt', {
      taskId: task.id,
    });
  }
  if (active && task.lease !== undefined && task.lease.fencingToken < task.attempts + 1) {
    throw new SchedulerError('state-invalid', 'an active lease is older than the attempt count', {
      taskId: task.id,
    });
  }
};

interface FailurePlan {
  readonly retry: boolean;
  readonly retryAtMs: number | null;
  readonly reason: string;
  readonly reconcileRequired: boolean;
}

/**
 * Deterministic scheduler state machine for one run. Dependencies, priorities, lease fencing,
 * retry backoff and the global attempt budget are evaluated against an injectable clock and host
 * platform; no filesystem, child process, engine or Droid session state is read here.
 */
export class Scheduler {
  private readonly tasks = new Map<string, Task>();
  private readonly retryAt = new Map<string, number>();
  private readonly failures = new Map<string, SchedulerFailure>();
  private readonly fencingTokens = new Map<string, number>();
  private fencingHighWater = 0;
  private readonly clock: Clock;
  private readonly platform: NodeJS.Platform;
  private readonly config: SchedulerConfig;
  private readonly run: string;
  private lastNow: number;

  constructor(
    rawTasks: unknown,
    rawOptions: SchedulerOptionsInput,
    environment: SchedulerEnvironment = {},
  ) {
    this.clock = environment.clock ?? systemClock;
    this.platform = environment.platform ?? process.platform;
    const options = parseOptions(rawOptions);
    const parsed = tasksSchema.safeParse(rawTasks);
    if (!parsed.success) throw invalidInput(describeIssues(parsed.error.issues));
    this.run = assertTaskSet(parsed.data);
    for (const task of parsed.data) {
      assertTaskConsistency(task);
      this.tasks.set(task.id, cloneTask(task));
      // Seed a lower bound even before the first lease, so every snapshot carries fencing state.
      const token = task.lease?.fencingToken ?? task.attempts + 1;
      this.fencingTokens.set(task.id, token);
      this.fencingHighWater = Math.max(this.fencingHighWater, token);
    }
    const taskAttempts = parsed.data.reduce((total, task) => total + task.maxAttempts, 0);
    this.config = {
      ...options,
      maxTotalAttempts: options.maxTotalAttempts ?? taskAttempts,
    };
    const now = this.clockMillis();
    // Logical time never regresses below persisted work, even when a resumed host clock is behind.
    this.lastNow = Math.max(now, latestTaskUpdate(parsed.data));
  }

  static restore(
    rawState: unknown,
    rawOptions: SchedulerOptionsInput,
    environment: SchedulerEnvironment = {},
  ): Scheduler {
    const parsed = schedulerStateSchema.safeParse(rawState);
    if (!parsed.success) throw invalidInput(describeIssues(parsed.error.issues));
    const scheduler = new Scheduler(parsed.data.tasks, rawOptions, environment);
    scheduler.applyState(parsed.data);
    return scheduler;
  }

  get runId(): string {
    return this.run;
  }

  get options(): SchedulerConfig {
    return { ...this.config, backoff: { ...this.config.backoff } };
  }

  /** Current instant after enforcing a monotonic clock, then expiring and promoting tasks. */
  reconcile(): readonly string[] {
    return this.reconcileAt().expired;
  }

  /** Ready tasks in claim order: highest priority, then stable ascending task id. */
  readyTasks(): readonly Task[] {
    this.reconcileAt();
    return sortReady([...this.tasks.values()]).map(cloneTask);
  }

  tasksInOrder(): readonly Task[] {
    return [...this.tasks.values()]
      .sort((left, right) => compareIds(left.id, right.id))
      .map(cloneTask);
  }

  stats(): SchedulerStats {
    this.reconcileAt();
    const tasks = [...this.tasks.values()];
    const count = (status: Task['status']): number =>
      tasks.filter((task) => task.status === status).length;
    return {
      total: tasks.length,
      pending: count('pending'),
      ready: count('ready'),
      active: tasks.filter((task) => ACTIVE_STATUSES.has(task.status)).length,
      completed: count('completed'),
      failed: count('failed'),
      blocked: count('blocked'),
      cancelled: count('cancelled'),
      superseded: count('superseded'),
      attemptsUsed: this.attemptsUsed(),
      attemptsRemaining: Math.max(0, this.config.maxTotalAttempts - this.attemptsUsed()),
      maxConcurrency: this.config.maxConcurrency,
    };
  }

  /**
   * Leases the next non-conflicting ready task. Returns null when the concurrency or global
   * attempt budget is exhausted. Declared write paths are checked against active tasks.
   */
  claimNext(rawOwner: string): SchedulerClaimResult | null {
    const { now } = this.reconcileAt();
    const owner = this.parseOwner(rawOwner);
    const active = [...this.tasks.values()].filter((task) => ACTIVE_STATUSES.has(task.status));
    if (active.length >= this.config.maxConcurrency) return null;
    if (this.attemptsUsed() >= this.config.maxTotalAttempts) return null;

    for (const candidate of sortReady([...this.tasks.values()])) {
      if (active.some((task) => writeScopesConflict(this.platform, task, candidate))) continue;
      const at = this.timeAt(candidate, now);
      const lease = this.mintLease(candidate, owner, now);
      const leased = this.replace(
        candidate,
        { status: 'leased', lease, updatedAt: at },
        candidate.id,
      );
      this.retryAt.delete(candidate.id);
      return { task: leased, lease: cloneLease(lease) };
    }
    return null;
  }

  start(rawTaskId: string, rawOwner: string, fencingToken: number): Task {
    const { now } = this.reconcileAt();
    const task = this.requireTask(rawTaskId);
    const owner = this.parseOwner(rawOwner);
    if (task.status !== 'leased') {
      throw new SchedulerError('not-ready', 'only a leased task can start', {
        taskId: task.id,
      });
    }
    this.verifyLease(task, owner, fencingToken, now);
    if (task.attempts >= task.maxAttempts) {
      throw new SchedulerError('budget-exhausted', 'the task attempt budget is exhausted', {
        taskId: task.id,
      });
    }
    const at = this.timeAt(task, now);
    if (this.attemptsUsed() >= this.config.maxTotalAttempts) {
      this.replace(task, { status: 'blocked', lease: undefined, updatedAt: at }, task.id);
      this.reconcileAt();
      throw new SchedulerError('budget-exhausted', 'the run attempt budget is exhausted', {
        taskId: task.id,
      });
    }
    const lease = this.mintLease(task, owner, now);
    return this.replace(
      task,
      {
        status: 'running',
        attempts: task.attempts + 1,
        lease,
        updatedAt: at,
      },
      task.id,
    );
  }

  /** Renews the lease without changing task status; the returned task carries the new token. */
  heartbeat(rawTaskId: string, rawOwner: string, fencingToken: number): Task {
    const { now } = this.reconcileAt();
    const task = this.requireTask(rawTaskId);
    const owner = this.parseOwner(rawOwner);
    if (!ACTIVE_STATUSES.has(task.status)) {
      throw new SchedulerError('state-invalid', 'only an active task can heartbeat', {
        taskId: task.id,
      });
    }
    this.verifyLease(task, owner, fencingToken, now);
    const lease = this.mintLease(task, owner, now);
    return this.replace(task, { lease, updatedAt: this.timeAt(task, now) }, task.id);
  }

  /**
   * Records a worker result without completing the task. The lease stays live so the leader can
   * verify the claims and then call `complete` with the same owner and token. A repeated report
   * for the same live lease is idempotent and merges any new evidence ids.
   */
  report(
    rawTaskId: string,
    rawOwner: string,
    fencingToken: number,
    rawEvidenceIds: unknown = [],
  ): Task {
    const { now } = this.reconcileAt();
    const task = this.requireTask(rawTaskId);
    const owner = this.parseOwner(rawOwner);
    if (task.status !== 'running' && task.status !== 'reported') {
      throw new SchedulerError('not-ready', 'only a running task can report', {
        taskId: task.id,
      });
    }
    this.verifyLease(task, owner, fencingToken, now);
    const evidence = evidenceIdsSchema.safeParse(rawEvidenceIds);
    if (!evidence.success) {
      throw invalidInput(`evidence ids are invalid: ${describeIssues(evidence.error.issues)}`);
    }
    return this.replace(
      task,
      {
        status: 'reported',
        evidenceIds: mergeEvidence(task.evidenceIds, evidence.data),
        updatedAt: this.timeAt(task, now),
      },
      task.id,
    );
  }

  complete(
    rawTaskId: string,
    rawOwner: string,
    fencingToken: number,
    rawEvidenceIds: unknown = [],
  ): Task {
    const { now } = this.reconcileAt();
    const task = this.requireTask(rawTaskId);
    const owner = this.parseOwner(rawOwner);
    if (task.status !== 'running' && task.status !== 'reported') {
      throw new SchedulerError('not-ready', 'only a running or reported task can complete', {
        taskId: task.id,
      });
    }
    this.verifyLease(task, owner, fencingToken, now);
    const evidence = evidenceIdsSchema.safeParse(rawEvidenceIds);
    if (!evidence.success) {
      throw invalidInput(`evidence ids are invalid: ${describeIssues(evidence.error.issues)}`);
    }
    const at = this.timeAt(task, now);
    const completed = this.replace(
      task,
      {
        status: 'completed',
        lease: undefined,
        evidenceIds: mergeEvidence(task.evidenceIds, evidence.data),
        updatedAt: at,
      },
      task.id,
    );
    this.reconcileAt();
    return completed;
  }

  /**
   * Records a failed attempt. Retryable failures return to pending until the exponential
   * backoff elapses; terminal failures block every dependent task.
   */
  fail(
    rawTaskId: string,
    rawOwner: string,
    fencingToken: number,
    rawFailure: SchedulerFailureClass,
    irreversible = false,
  ): SchedulerFailResult {
    const { now } = this.reconcileAt();
    const task = this.requireTask(rawTaskId);
    const owner = this.parseOwner(rawOwner);
    if (task.status !== 'running') {
      throw new SchedulerError('not-ready', 'only a running task can fail', {
        taskId: task.id,
      });
    }
    this.verifyLease(task, owner, fencingToken, now);
    const failure = schedulerFailureClassSchema.safeParse(rawFailure);
    if (!failure.success) throw invalidInput('failure class is invalid');
    if (typeof irreversible !== 'boolean') throw invalidInput('irreversible must be a boolean');

    const blockedBefore = this.blockedIds();
    const plan = this.planFailure(task, failure.data, now, irreversible);
    const at = this.timeAt(task, now);
    this.failures.set(
      task.id,
      schedulerFailureSchema.parse({ failure: failure.data, reason: plan.reason, at }),
    );
    if (plan.retry && plan.retryAtMs !== null) {
      this.retryAt.set(task.id, plan.retryAtMs);
      this.replace(task, { status: 'pending', lease: undefined, updatedAt: at }, task.id);
    } else {
      this.retryAt.delete(task.id);
      this.replace(
        task,
        {
          status: failure.data === 'cancelled' ? 'cancelled' : 'failed',
          lease: undefined,
          updatedAt: at,
        },
        task.id,
      );
    }
    this.reconcileAt();
    const blockedAfter = this.blockedIds();
    return {
      task: cloneTask(this.requireTask(task.id)),
      retry: plan.retry,
      retryAt: plan.retry ? new Date(plan.retryAtMs ?? now).toISOString() : null,
      reason: plan.reason,
      reconcileRequired: plan.reconcileRequired,
      blockedTaskIds: [...blockedAfter].filter((taskId) => !blockedBefore.has(taskId)).sort(),
    };
  }

  /** Releases an unstarted lease without consuming an attempt. Running tasks must use `fail`. */
  release(rawTaskId: string, rawOwner: string, fencingToken: number): Task {
    const { now } = this.reconcileAt();
    const task = this.requireTask(rawTaskId);
    const owner = this.parseOwner(rawOwner);
    if (task.status !== 'leased') {
      throw new SchedulerError('not-ready', 'only an unstarted lease can be released', {
        taskId: task.id,
      });
    }
    this.verifyLease(task, owner, fencingToken, now);
    this.replace(
      task,
      { status: 'pending', lease: undefined, updatedAt: this.timeAt(task, now) },
      task.id,
    );
    this.reconcileAt();
    return cloneTask(this.requireTask(task.id));
  }

  /**
   * Terminates every unfinished task for a run-level stop. Failed and blocked tasks are already
   * terminal and keep their recorded reason; completed and superseded work is never rewritten.
   */
  cancelAll(): readonly string[] {
    const { now } = this.reconcileAt();
    const cancelled: string[] = [];
    for (const task of this.tasksInOrder()) {
      if (FINISHED_STATUSES.has(task.status)) continue;
      if (task.status === 'failed' || task.status === 'blocked') continue;
      const at = this.timeAt(task, now);
      this.retryAt.delete(task.id);
      this.failures.set(task.id, {
        failure: 'cancelled',
        reason: 'run cancelled',
        at,
      });
      this.replace(task, { status: 'cancelled', lease: undefined, updatedAt: at }, task.id);
      cancelled.push(task.id);
    }
    this.reconcileAt();
    return cancelled.sort();
  }

  /** Pure snapshot; call `reconcile()` first when the caller needs expired leases reflected. */
  exportState(): SchedulerState {
    return schedulerStateSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      runId: this.run,
      tasks: this.tasksInOrder(),
      retryAt: [...this.retryAt.entries()]
        .map(([taskId, at]) => ({ taskId, at: new Date(at).toISOString() }))
        .sort((left, right) => compareIds(left.taskId, right.taskId)),
      failures: [...this.failures.entries()]
        .map(([taskId, failure]) => ({ taskId, ...failure }))
        .sort((left, right) => compareIds(left.taskId, right.taskId)),
      fencingHighWater: this.fencingHighWater,
      fencingTokens: [...this.fencingTokens.entries()]
        .map(([taskId, fencingToken]) => ({ taskId, fencingToken }))
        .sort((left, right) => compareIds(left.taskId, right.taskId)),
      lastNow: new Date(this.lastNow).toISOString(),
    });
  }

  private applyState(state: SchedulerState): void {
    if (state.runId !== this.run) {
      throw new SchedulerError('state-invalid', 'scheduler state belongs to another run');
    }
    const taskIds = new Set(this.tasks.keys());
    const lastNow = Date.parse(state.lastNow);
    const latestUpdate = latestTaskUpdate([...this.tasks.values()]);
    if (state.fencingHighWater < this.fencingHighWater) {
      throw new SchedulerError('state-invalid', 'fencing high-water is below a task token');
    }
    const fencingIds = new Set<string>();
    for (const entry of state.fencingTokens) {
      if (!taskIds.has(entry.taskId)) {
        throw new SchedulerError('state-invalid', 'fencing state names an unknown task');
      }
      if (fencingIds.has(entry.taskId)) {
        throw new SchedulerError('state-invalid', 'fencing state repeats a task');
      }
      const task = this.requireTask(entry.taskId);
      const currentToken = task.lease?.fencingToken ?? 0;
      if (
        entry.fencingToken < currentToken ||
        entry.fencingToken < task.attempts + 1 ||
        entry.fencingToken > state.fencingHighWater
      ) {
        throw new SchedulerError(
          'state-invalid',
          'fencing state is inconsistent with the task or high-water',
        );
      }
      fencingIds.add(entry.taskId);
      this.fencingTokens.set(entry.taskId, entry.fencingToken);
    }
    for (const task of this.tasks.values()) {
      if (!fencingIds.has(task.id)) {
        throw new SchedulerError('state-invalid', 'fencing state is missing a task', {
          taskId: task.id,
        });
      }
    }
    this.fencingHighWater = state.fencingHighWater;
    const retryIds = new Set<string>();
    for (const entry of state.retryAt) {
      if (!taskIds.has(entry.taskId)) {
        throw new SchedulerError('state-invalid', 'retry state names an unknown task');
      }
      if (retryIds.has(entry.taskId)) {
        throw new SchedulerError('state-invalid', 'retry state repeats a task');
      }
      const task = this.requireTask(entry.taskId);
      if (task.status !== 'pending') {
        throw new SchedulerError('state-invalid', 'only a pending task can carry a retry time');
      }
      retryIds.add(entry.taskId);
      this.retryAt.set(entry.taskId, Date.parse(entry.at));
    }
    const failureIds = new Set<string>();
    for (const entry of state.failures) {
      if (!taskIds.has(entry.taskId)) {
        throw new SchedulerError('state-invalid', 'failure state names an unknown task');
      }
      if (failureIds.has(entry.taskId)) {
        throw new SchedulerError('state-invalid', 'failure state repeats a task');
      }
      if (Date.parse(entry.at) > lastNow) {
        throw new SchedulerError('state-invalid', 'failure state is newer than the snapshot');
      }
      failureIds.add(entry.taskId);
      this.failures.set(entry.taskId, {
        failure: entry.failure,
        reason: entry.reason,
        at: entry.at,
      });
    }
    this.lastNow = Math.max(this.lastNow, lastNow, latestUpdate);
  }

  private reconcileAt(): { readonly now: number; readonly expired: readonly string[] } {
    const now = this.currentMillis();
    const expired: string[] = [];
    for (const task of this.tasks.values()) {
      if (!ACTIVE_STATUSES.has(task.status) || task.lease === undefined) continue;
      if (!isLeaseExpired(task, new Date(now))) continue;
      expired.push(task.id);
      const at = this.timeAt(task, now);
      if (task.status === 'leased') {
        this.replace(task, { status: 'pending', lease: undefined, updatedAt: at }, task.id);
        continue;
      }
      const plan = this.planFailure(task, 'timeout', now, false);
      this.failures.set(
        task.id,
        schedulerFailureSchema.parse({ failure: 'timeout', reason: plan.reason, at }),
      );
      if (plan.retry && plan.retryAtMs !== null) {
        this.retryAt.set(task.id, plan.retryAtMs);
        this.replace(task, { status: 'pending', lease: undefined, updatedAt: at }, task.id);
      } else {
        this.retryAt.delete(task.id);
        this.replace(task, { status: 'failed', lease: undefined, updatedAt: at }, task.id);
      }
    }

    let changed = true;
    while (changed) {
      changed = false;
      for (const task of [...this.tasks.values()]) {
        if (task.status !== 'pending' && task.status !== 'ready') continue;
        const at = this.timeAt(task, now);
        if (task.attempts >= task.maxAttempts) {
          this.retryAt.delete(task.id);
          this.replace(task, { status: 'failed', lease: undefined, updatedAt: at }, task.id);
          changed = true;
          continue;
        }
        const failedDependency = task.dependencies.find((dependencyId) => {
          const dependency = this.tasks.get(dependencyId);
          return dependency !== undefined && FAILED_DEPENDENCY_STATUSES.has(dependency.status);
        });
        if (failedDependency !== undefined) {
          this.retryAt.delete(task.id);
          this.replace(task, { status: 'blocked', lease: undefined, updatedAt: at }, task.id);
          changed = true;
          continue;
        }
        const dependenciesComplete = this.dependenciesComplete(task);
        if (task.status === 'ready' && !dependenciesComplete) {
          this.retryAt.delete(task.id);
          this.replace(task, { status: 'pending', updatedAt: at }, task.id);
          changed = true;
          continue;
        }
        if (task.status === 'pending') {
          const retry = this.retryAt.get(task.id) ?? 0;
          if (retry <= now && dependenciesComplete) {
            this.replace(task, { status: 'ready', updatedAt: at }, task.id);
            this.retryAt.delete(task.id);
            changed = true;
          }
        }
      }
    }

    // A spent global budget must not leave claimable work that no caller can ever start.
    if (this.attemptsUsed() >= this.config.maxTotalAttempts) {
      for (const task of this.tasks.values()) {
        if (task.status !== 'pending' && task.status !== 'ready') continue;
        this.retryAt.delete(task.id);
        this.replace(
          task,
          { status: 'blocked', lease: undefined, updatedAt: this.timeAt(task, now) },
          task.id,
        );
      }
    }
    return { now, expired: expired.sort(compareIds) };
  }

  private planFailure(
    task: Task,
    failure: FailureClass,
    now: number,
    irreversible: boolean,
  ): FailurePlan {
    const decision = classifyFailure(
      failure,
      task.attempts,
      Math.max(0, task.maxAttempts - 1),
      irreversible,
    );
    if (!decision.retry) {
      return {
        retry: false,
        retryAtMs: null,
        reason: decision.reason,
        reconcileRequired: decision.reconcileRequired,
      };
    }
    if (this.attemptsUsed() >= this.config.maxTotalAttempts) {
      return {
        retry: false,
        retryAtMs: null,
        reason: 'the run attempt budget is exhausted',
        reconcileRequired: false,
      };
    }
    const delay = Math.min(
      this.config.backoff.maxMs,
      this.config.backoff.baseMs * 2 ** Math.max(0, task.attempts - 1),
    );
    return {
      retry: true,
      retryAtMs: now + delay,
      reason: decision.reason,
      reconcileRequired: decision.reconcileRequired,
    };
  }

  private verifyLease(task: Task, owner: string, fencingToken: number, now: number): void {
    try {
      assertLeaseValid(task, owner, fencingToken, new Date(now));
    } catch (cause) {
      if (cause instanceof LeaseError) {
        throw new SchedulerError('lease-invalid', cause.message, {
          taskId: task.id,
          reason: cause.reason,
          cause,
        });
      }
      throw cause;
    }
  }

  private mintLease(task: Task, owner: string, now: number): TaskLease {
    try {
      const previousToken = Math.max(this.fencingTokens.get(task.id) ?? 0, this.fencingHighWater);
      const seed: Task = {
        ...task,
        lease:
          task.lease === undefined
            ? { owner, fencingToken: previousToken, expiresAt: new Date(0).toISOString() }
            : { ...task.lease, fencingToken: Math.max(task.lease.fencingToken, previousToken) },
      };
      const lease = nextTaskLease(seed, owner, new Date(now), this.config.leaseTtlMs);
      this.fencingTokens.set(task.id, lease.fencingToken);
      this.fencingHighWater = Math.max(this.fencingHighWater, lease.fencingToken);
      return lease;
    } catch (cause) {
      if (cause instanceof LeaseError || cause instanceof ZodError) {
        throw new SchedulerError('lease-invalid', 'cannot mint a task lease', {
          taskId: task.id,
          reason: cause instanceof LeaseError ? cause.reason : 'invalid',
          cause,
        });
      }
      throw cause;
    }
  }

  private replace(task: Task, patch: Partial<Task>, taskId: string): Task {
    const next = taskSchema.safeParse({ ...cloneTask(task), ...patch });
    if (!next.success) {
      throw new SchedulerError('state-invalid', 'task transition is invalid', {
        taskId,
        reason: describeIssues(next.error.issues),
      });
    }
    const stored = cloneTask(next.data);
    this.tasks.set(taskId, stored);
    return cloneTask(stored);
  }

  private requireTask(rawTaskId: string): Task {
    const taskId = taskIdSchema.safeParse(rawTaskId);
    if (!taskId.success) throw invalidInput('task id must be a valid task id');
    const task = this.tasks.get(taskId.data);
    if (task === undefined) {
      throw new SchedulerError('task-missing', 'the scheduled task does not exist', {
        taskId: taskId.data,
      });
    }
    return task;
  }

  private parseOwner(rawOwner: string): string {
    const parsed = agentIdSchema.safeParse(rawOwner);
    if (!parsed.success) throw invalidInput('lease owner must be an agent id');
    return parsed.data;
  }

  private dependenciesComplete(task: Task): boolean {
    return task.dependencies.every(
      (dependencyId) => this.tasks.get(dependencyId)?.status === 'completed',
    );
  }

  private attemptsUsed(): number {
    return [...this.tasks.values()].reduce((total, task) => total + task.attempts, 0);
  }

  private blockedIds(): Set<string> {
    return new Set(
      [...this.tasks.values()].filter((task) => task.status === 'blocked').map((task) => task.id),
    );
  }

  private timeAt(task: Task, now: number): string {
    if (now < Date.parse(task.updatedAt)) {
      throw new SchedulerError('state-invalid', 'the clock precedes the task update', {
        taskId: task.id,
      });
    }
    return new Date(now).toISOString();
  }

  private clockMillis(): number {
    let now: Date;
    try {
      now = this.clock.now();
    } catch (cause) {
      throw new SchedulerError('state-invalid', 'the clock failed', { cause });
    }
    const millis = now.getTime();
    if (!Number.isFinite(millis)) {
      throw new SchedulerError('state-invalid', 'the clock returned an invalid date');
    }
    return millis;
  }

  private currentMillis(): number {
    const millis = Math.max(this.clockMillis(), this.lastNow);
    this.lastNow = millis;
    return millis;
  }
}
