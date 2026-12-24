import { describe, expect, it } from 'vitest';

import { Scheduler, SchedulerError, taskSchema, type Task } from '../../src/index.js';
import { ManualClock } from '../../src/testing/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = '2024-05-01T10:00:00.000Z';
const OWNER = 'executor-1';
const OPTIONS = {
  maxConcurrency: 2,
  leaseTtlMs: 60_000,
  backoff: { baseMs: 1_000, maxMs: 8_000 },
} as const;

interface TaskOverrides {
  readonly dependencies?: readonly string[];
  readonly writePaths?: readonly string[];
  readonly priority?: number;
  readonly maxAttempts?: number;
  readonly status?: Task['status'];
  readonly attempts?: number;
  readonly lease?: Task['lease'];
  readonly runId?: string;
}

const task = (id: string, overrides: TaskOverrides = {}): Task =>
  taskSchema.parse({
    schemaVersion: 1,
    id,
    runId: overrides.runId ?? RUN_ID,
    title: `Task ${id}`,
    description: `Work for ${id}`,
    role: 'executor',
    status: overrides.status ?? 'pending',
    dependencies: overrides.dependencies ?? [],
    writePaths: overrides.writePaths ?? [],
    acceptanceCriteria: [],
    priority: overrides.priority ?? 0,
    attempts: overrides.attempts ?? 0,
    maxAttempts: overrides.maxAttempts ?? 3,
    lease: overrides.lease,
    createdAt: AT,
    updatedAt: AT,
    evidenceIds: [],
  });

const setup = (
  tasks: readonly Task[],
  options: Partial<typeof OPTIONS> & { maxTotalAttempts?: number } = {},
  at = AT,
  platform: NodeJS.Platform = 'linux',
): { scheduler: Scheduler; clock: ManualClock } => {
  const clock = new ManualClock(at);
  return {
    clock,
    scheduler: new Scheduler(
      tasks,
      {
        ...OPTIONS,
        ...options,
        backoff: { ...OPTIONS.backoff, ...(options.backoff ?? {}) },
      },
      { clock, platform },
    ),
  };
};

const caught = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to throw');
};

const ids = (tasks: readonly Task[]): string[] => tasks.map((entry) => entry.id);

const overlap = (left: string, right: string): boolean => {
  const a = left.split('/');
  const b = right.split('/');
  const common = Math.min(a.length, b.length);
  for (let index = 0; index < common; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
};

describe('Scheduler validation', () => {
  it('rejects an empty, mixed-run, duplicate or cyclic task set', () => {
    expect(() => setup([])).toThrow(SchedulerError);
    expect(() =>
      setup([task('t-a'), task('t-b', { runId: '8c9e6679-7425-40de-944b-e07fc1f90ae7' })]),
    ).toThrow(/same run/);
    expect(() => setup([task('t-a'), task('t-a')])).toThrow(/duplicate task id/);
    expect(() =>
      setup([task('t-a', { dependencies: ['t-b'] }), task('t-b', { dependencies: ['t-a'] })]),
    ).toThrow(/cycle/i);
    expect(() => setup([task('t-a', { dependencies: ['t-missing'] })])).toThrow(/unknown task/);
  });

  it('rejects a stored ready or active task whose dependencies are incomplete', () => {
    expect(() =>
      setup([task('t-b'), task('t-a', { status: 'ready', dependencies: ['t-b'] })]),
    ).toThrow(/incomplete dependencies/);
    expect(() =>
      setup([task('t-b'), task('t-a', { status: 'leased', dependencies: ['t-b'] })]),
    ).toThrow(/incomplete dependencies/);
  });

  it('rejects invalid options and inconsistent active state', () => {
    expect(() => setup([task('t-a')], { maxConcurrency: 0 } as never)).toThrow(/maxConcurrency/);
    expect(() => setup([task('t-a')], { backoff: { baseMs: 20, maxMs: 10 } } as never)).toThrow(
      /backoff/,
    );

    const active = { ...task('t-a', { status: 'running', attempts: 1 }), lease: undefined };
    expect(() => setup([active])).toThrow(/must carry a lease/);
    const staleToken = {
      ...task('t-a', { status: 'running', attempts: 2 }),
      lease: { owner: OWNER, fencingToken: 2, expiresAt: '2024-05-01T10:01:00.000Z' },
    };
    expect(() => setup([staleToken])).toThrow(/older than the attempt count/);
    const terminal = {
      ...task('t-a', { status: 'completed' }),
      lease: { owner: OWNER, fencingToken: 1, expiresAt: '2024-05-01T10:01:00.000Z' },
    };
    expect(() => setup([terminal])).toThrow(/must not carry a lease/);
  });
});

describe('Scheduler run cancellation', () => {
  it('cancels every unfinished task without rewriting terminal history', () => {
    const lease = (fencingToken: number): Task['lease'] => ({
      owner: OWNER,
      fencingToken,
      expiresAt: '2024-05-01T10:01:00.000Z',
    });
    const { scheduler, clock } = setup([
      task('t-pending'),
      task('t-leased', { status: 'leased', lease: lease(1) }),
      task('t-running', { status: 'running', attempts: 1, lease: lease(2) }),
      task('t-completed', { status: 'completed', attempts: 1 }),
      task('t-failed', { status: 'failed', attempts: 1 }),
      task('t-blocked', { status: 'blocked', attempts: 1 }),
    ]);

    const cancelled = scheduler.cancelAll();
    expect(cancelled).toEqual(['t-leased', 't-pending', 't-running']);
    const statuses = new Map(
      scheduler.tasksInOrder().map((entry) => [entry.id, entry.status] as const),
    );
    expect(statuses.get('t-pending')).toBe('cancelled');
    expect(statuses.get('t-leased')).toBe('cancelled');
    expect(statuses.get('t-running')).toBe('cancelled');
    expect(statuses.get('t-completed')).toBe('completed');
    expect(statuses.get('t-failed')).toBe('failed');
    expect(statuses.get('t-blocked')).toBe('blocked');
    expect(scheduler.tasksInOrder().every((entry) => entry.lease === undefined)).toBe(true);

    const state = scheduler.exportState();
    const restored = Scheduler.restore(state, OPTIONS, { clock });
    expect(restored.tasksInOrder().map((entry) => entry.status)).toEqual(
      scheduler.tasksInOrder().map((entry) => entry.status),
    );
  });
});

describe('Scheduler readiness, priority and conflicts', () => {
  it('orders ready work by priority then stable id and waits for dependencies', () => {
    const { scheduler } = setup(
      [
        task('t-a', { priority: 1 }),
        task('t-b', { priority: 5 }),
        task('t-c', { priority: 10, dependencies: ['t-a'] }),
        task('t-d', { priority: 1 }),
      ],
      { maxConcurrency: 3 },
    );

    expect(ids(scheduler.readyTasks())).toEqual(['t-b', 't-a', 't-d']);

    const first = scheduler.claimNext(OWNER);
    expect(first?.task.id).toBe('t-b');
    const started = scheduler.start('t-b', OWNER, first?.lease.fencingToken ?? 0);
    scheduler.complete('t-b', OWNER, started.lease?.fencingToken ?? 0);

    const second = scheduler.claimNext(OWNER);
    expect(second?.task.id).toBe('t-a');
    const secondStarted = scheduler.start('t-a', OWNER, second?.lease.fencingToken ?? 0);
    scheduler.complete('t-a', OWNER, secondStarted.lease?.fencingToken ?? 0);

    expect(ids(scheduler.readyTasks())).toEqual(['t-c', 't-d']);
  });

  it('orders opaque ids by code unit so claim order does not depend on host locale', () => {
    const { scheduler } = setup([task('b-task'), task('A-task'), task('a_task')], {
      maxConcurrency: 3,
    });
    expect(ids(scheduler.readyTasks())).toEqual(['A-task', 'a_task', 'b-task']);
  });

  it('caps concurrency and skips a task whose declared write paths overlap active work', () => {
    const { scheduler } = setup(
      [
        task('t-a', { priority: 3, writePaths: ['src'] }),
        task('t-b', { priority: 2, writePaths: ['src/deep/file.ts'] }),
        task('t-c', { priority: 1, writePaths: ['docs'] }),
        task('t-d', { priority: 0, writePaths: ['tests'] }),
      ],
      { maxConcurrency: 2 },
    );

    const first = scheduler.claimNext(OWNER);
    expect(first?.task.id).toBe('t-a');
    const second = scheduler.claimNext('executor-2');
    expect(second?.task.id).toBe('t-c');
    expect(scheduler.claimNext('executor-3')).toBeNull();
    expect(scheduler.stats()).toMatchObject({ active: 2, ready: 2 });

    const started = scheduler.start('t-a', OWNER, first?.lease.fencingToken ?? 0);
    scheduler.complete('t-a', OWNER, started.lease?.fencingToken ?? 0);
    expect(scheduler.claimNext('executor-3')?.task.id).toBe('t-b');
  });

  it('case-folds write paths on win32 but keeps them distinct on linux', () => {
    const tasks = [
      task('t-a', { priority: 2, writePaths: ['src/App.ts'] }),
      task('t-b', { priority: 1, writePaths: ['src/app.ts'] }),
    ];
    const windows = setup(tasks, { maxConcurrency: 2 }, AT, 'win32').scheduler;
    expect(windows.claimNext(OWNER)?.task.id).toBe('t-a');
    expect(windows.claimNext('executor-2')).toBeNull();

    const linux = setup(tasks, { maxConcurrency: 2 }, AT, 'linux').scheduler;
    expect(linux.claimNext(OWNER)?.task.id).toBe('t-a');
    expect(linux.claimNext('executor-2')?.task.id).toBe('t-b');
  });

  it('does not treat a shared prefix as a conflict without a path segment boundary', () => {
    const { scheduler } = setup(
      [
        task('t-a', { priority: 2, writePaths: ['src'] }),
        task('t-b', { priority: 1, writePaths: ['src2'] }),
      ],
      { maxConcurrency: 2 },
    );

    expect(scheduler.claimNext(OWNER)?.task.id).toBe('t-a');
    expect(scheduler.claimNext('executor-2')?.task.id).toBe('t-b');
    expect(overlap('src', 'src2')).toBe(false);
  });
});

describe('Scheduler leases', () => {
  it('fences stale owners and tokens, renews a live lease and requeues an expired unstarted lease', () => {
    const { scheduler, clock } = setup([task('t-a')], { maxConcurrency: 1 });
    const claimed = scheduler.claimNext(OWNER);
    if (claimed === null) throw new Error('expected a claim');
    const token = claimed.lease.fencingToken;

    expect(caught(() => scheduler.start('t-a', 'executor-2', token))).toMatchObject({
      code: 'lease-invalid',
      reason: 'owner',
    });
    expect(caught(() => scheduler.start('t-a', OWNER, token + 1))).toMatchObject({
      code: 'lease-invalid',
      reason: 'fencing-token',
    });

    clock.advance(30_000);
    const renewed = scheduler.heartbeat('t-a', OWNER, token);
    expect(renewed.lease?.fencingToken).toBe(token + 1);
    expect(() => scheduler.start('t-a', OWNER, token)).toThrow(/stale/);
    clock.advance(60_001);
    expect(scheduler.reconcile()).toEqual(['t-a']);
    expect(scheduler.readyTasks().map((entry) => entry.id)).toEqual(['t-a']);

    const reclaimed = scheduler.claimNext(OWNER);
    if (reclaimed === null) throw new Error('expected a reclaimed task');
    expect(reclaimed.lease.fencingToken).toBeGreaterThan(token + 1);
    expect(() => scheduler.start('t-a', OWNER, token + 1)).toThrow(/stale/);
    scheduler.start('t-a', OWNER, reclaimed.lease.fencingToken);
  });

  it('expires a running lease as a retryable timeout and keeps the attempt budget honest', () => {
    const { scheduler, clock } = setup([task('t-a', { maxAttempts: 2 })], { maxConcurrency: 1 });
    const first = scheduler.claimNext(OWNER);
    if (first === null) throw new Error('expected a claim');
    const running = scheduler.start('t-a', OWNER, first.lease.fencingToken);
    clock.advance(60_001);
    expect(scheduler.stats()).toMatchObject({ active: 0, failed: 0, pending: 1, attemptsUsed: 1 });
    clock.advance(1_000);
    const retry = scheduler.readyTasks();
    expect(retry.map((entry) => entry.id)).toEqual(['t-a']);
    const second = scheduler.claimNext(OWNER);
    if (second === null) throw new Error('expected a retry claim');
    const secondRun = scheduler.start('t-a', OWNER, second.lease.fencingToken);
    expect(secondRun.attempts).toBe(2);
    expect(running.attempts).toBe(1);
    scheduler.complete('t-a', OWNER, secondRun.lease?.fencingToken ?? 0);
    expect(scheduler.stats()).toMatchObject({ completed: 1, attemptsUsed: 2 });
  });

  it('records a report without completing and lets the leader finish on the same lease', () => {
    const { scheduler } = setup([task('t-a')], { maxConcurrency: 1 });
    const claim = scheduler.claimNext(OWNER);
    if (claim === null) throw new Error('expected a claim');
    const running = scheduler.start('t-a', OWNER, claim.lease.fencingToken);
    const token = running.lease?.fencingToken ?? 0;
    const reported = scheduler.report('t-a', OWNER, token, ['ev-a']);
    expect(reported.status).toBe('reported');
    expect(reported.lease?.fencingToken).toBe(token);
    const repeated = scheduler.report('t-a', OWNER, token, ['ev-b']);
    expect(repeated.evidenceIds).toEqual(['ev-a', 'ev-b']);
    expect(caught(() => scheduler.report('t-a', OWNER, token + 1))).toMatchObject({
      code: 'lease-invalid',
    });
    const completed = scheduler.complete('t-a', OWNER, token, ['ev-c']);
    expect(completed.status).toBe('completed');
    expect(completed.lease).toBeUndefined();
    expect(completed.evidenceIds).toEqual(['ev-a', 'ev-b', 'ev-c']);
    expect(caught(() => scheduler.report('t-a', OWNER, token))).toMatchObject({
      code: 'not-ready',
    });
  });

  it('rejects a merged report that would exceed the evidence cap', () => {
    const { scheduler } = setup([task('t-a')], { maxConcurrency: 1 });
    const claim = scheduler.claimNext(OWNER);
    if (claim === null) throw new Error('expected a claim');
    const running = scheduler.start('t-a', OWNER, claim.lease.fencingToken);
    const token = running.lease?.fencingToken ?? 0;
    const first = Array.from({ length: 200 }, (_, index) => `ev-first-${String(index)}`);
    const second = Array.from({ length: 200 }, (_, index) => `ev-second-${String(index)}`);
    scheduler.report('t-a', OWNER, token, first);
    expect(caught(() => scheduler.report('t-a', OWNER, token, second))).toMatchObject({
      code: 'invalid-input',
    });
    const record = scheduler.tasksInOrder().find((entry) => entry.id === 't-a');
    expect(record?.status).toBe('reported');
    expect(record?.evidenceIds).toHaveLength(200);
  });
});

describe('Scheduler retries and budgets', () => {
  it('backs off retries and blocks every dependent after the task budget is exhausted', () => {
    const { scheduler, clock } = setup(
      [
        task('t-root', { priority: 3, maxAttempts: 2 }),
        task('t-child', { dependencies: ['t-root'] }),
        task('t-grandchild', { dependencies: ['t-child'] }),
      ],
      { maxConcurrency: 1 },
    );

    const first = scheduler.claimNext(OWNER);
    if (first === null) throw new Error('expected a claim');
    const started = scheduler.start('t-root', OWNER, first.lease.fencingToken);
    const failed = scheduler.fail('t-root', OWNER, started.lease?.fencingToken ?? 0, 'engine');
    expect(failed).toMatchObject({ retry: true, retryAt: '2024-05-01T10:00:01.000Z' });
    expect(scheduler.readyTasks()).toEqual([]);
    clock.advance(999);
    expect(scheduler.readyTasks()).toEqual([]);
    clock.advance(1);
    expect(ids(scheduler.readyTasks())).toEqual(['t-root']);
    expect(scheduler.stats()).toMatchObject({ pending: 2, ready: 1, attemptsUsed: 1 });

    const second = scheduler.claimNext(OWNER);
    if (second === null) throw new Error('expected a retry claim');
    const secondRun = scheduler.start('t-root', OWNER, second.lease.fencingToken);
    const terminal = scheduler.fail('t-root', OWNER, secondRun.lease?.fencingToken ?? 0, 'engine');
    expect(terminal).toMatchObject({
      retry: false,
      blockedTaskIds: ['t-child', 't-grandchild'],
    });
    expect(scheduler.tasksInOrder()).toMatchObject([
      { id: 't-child', status: 'blocked' },
      { id: 't-grandchild', status: 'blocked' },
      { id: 't-root', status: 'failed' },
    ]);
    expect(scheduler.stats()).toMatchObject({ failed: 1, blocked: 2, attemptsUsed: 2 });
  });

  it('doubles backoff per attempt and clamps it at the configured maximum', () => {
    const { scheduler, clock } = setup([task('t-a', { maxAttempts: 4 })], {
      maxConcurrency: 1,
      backoff: { baseMs: 1_000, maxMs: 1_500 },
    });

    const failOnce = (expectedRetryAt: string): void => {
      const claim = scheduler.claimNext(OWNER);
      if (claim === null) throw new Error('expected a claim');
      const started = scheduler.start('t-a', OWNER, claim.lease.fencingToken);
      const result = scheduler.fail('t-a', OWNER, started.lease?.fencingToken ?? 0, 'engine');
      expect(result).toMatchObject({ retry: true, retryAt: expectedRetryAt });
    };

    failOnce('2024-05-01T10:00:01.000Z');
    clock.advance(1_000);
    failOnce('2024-05-01T10:00:02.500Z');
    clock.advance(1_500);
    failOnce('2024-05-01T10:00:04.000Z');
  });

  it('does not retry permission, cancellation or unknown outcomes', () => {
    for (const [failure, status] of [
      ['permission', 'failed'],
      ['cancelled', 'cancelled'],
      ['unknown', 'failed'],
    ] as const) {
      const { scheduler } = setup([task('t-a')], { maxConcurrency: 1 });
      const claim = scheduler.claimNext(OWNER);
      if (claim === null) throw new Error('expected a claim');
      const started = scheduler.start('t-a', OWNER, claim.lease.fencingToken);
      const result = scheduler.fail('t-a', OWNER, started.lease?.fencingToken ?? 0, failure);
      expect(result.retry).toBe(false);
      expect(result.task.status).toBe(status);
      if (failure === 'unknown') expect(result.reconcileRequired).toBe(true);
    }
  });

  it('never retries an irreversible failure and blocks its dependents', () => {
    const { scheduler } = setup(
      [task('t-a', { maxAttempts: 3 }), task('t-b', { dependencies: ['t-a'] })],
      { maxConcurrency: 1 },
    );
    const claim = scheduler.claimNext(OWNER);
    if (claim === null) throw new Error('expected a claim');
    const started = scheduler.start('t-a', OWNER, claim.lease.fencingToken);
    const result = scheduler.fail('t-a', OWNER, started.lease?.fencingToken ?? 0, 'engine', true);
    expect(result).toMatchObject({
      retry: false,
      retryAt: null,
      task: { status: 'failed' },
      blockedTaskIds: ['t-b'],
    });
  });

  it('stops a run when the global attempt budget is exhausted', () => {
    const { scheduler } = setup([task('t-a', { priority: 2 }), task('t-b', { priority: 1 })], {
      maxConcurrency: 2,
      maxTotalAttempts: 1,
    });
    const first = scheduler.claimNext(OWNER);
    const second = scheduler.claimNext('executor-2');
    if (first === null || second === null) throw new Error('expected two claims');
    scheduler.start('t-a', OWNER, first.lease.fencingToken);

    expect(
      caught(() => scheduler.start('t-b', 'executor-2', second.lease.fencingToken)),
    ).toMatchObject({ code: 'budget-exhausted', taskId: 't-b' });
    expect(scheduler.stats()).toMatchObject({ blocked: 1, attemptsRemaining: 0 });
    expect(scheduler.claimNext('executor-3')).toBeNull();
  });

  it('blocks claimable work left over when the global attempt budget is already spent', () => {
    const { scheduler } = setup([task('t-a', { priority: 2 }), task('t-b', { priority: 1 })], {
      maxConcurrency: 2,
      maxTotalAttempts: 1,
    });
    const first = scheduler.claimNext(OWNER);
    if (first === null) throw new Error('expected a claim');
    const started = scheduler.start('t-a', OWNER, first.lease.fencingToken);
    scheduler.complete('t-a', OWNER, started.lease?.fencingToken ?? 0);

    expect(scheduler.stats()).toMatchObject({
      completed: 1,
      blocked: 1,
      ready: 0,
      attemptsRemaining: 0,
    });
    expect(scheduler.claimNext('executor-2')).toBeNull();
    expect(scheduler.tasksInOrder().find((entry) => entry.id === 't-b')?.status).toBe('blocked');
  });

  it('releases an unstarted lease without consuming an attempt', () => {
    const { scheduler } = setup([task('t-a')], { maxConcurrency: 1 });
    const claim = scheduler.claimNext(OWNER);
    if (claim === null) throw new Error('expected a claim');
    const released = scheduler.release('t-a', OWNER, claim.lease.fencingToken);
    expect(released).toMatchObject({ status: 'ready', attempts: 0 });
    expect(scheduler.stats().attemptsUsed).toBe(0);
  });
});

describe('Scheduler snapshots', () => {
  it('round-trips active leases and retry backoff state', () => {
    const { scheduler, clock } = setup(
      [task('t-a', { maxAttempts: 2 }), task('t-b', { dependencies: ['t-a'] })],
      { maxConcurrency: 1 },
    );
    const claim = scheduler.claimNext(OWNER);
    if (claim === null) throw new Error('expected a claim');
    const running = scheduler.start('t-a', OWNER, claim.lease.fencingToken);
    const failed = scheduler.fail('t-a', OWNER, running.lease?.fencingToken ?? 0, 'engine');
    expect(failed.retry).toBe(true);

    const state = scheduler.exportState();
    const fencingToken = state.fencingTokens.find((entry) => entry.taskId === 't-a')?.fencingToken;
    if (fencingToken === undefined) throw new Error('expected a fencing token');
    const restored = Scheduler.restore(state, OPTIONS, {
      clock,
      platform: 'linux' as NodeJS.Platform,
    });
    expect(restored.readyTasks()).toEqual([]);
    clock.advance(1_000);
    expect(ids(restored.readyTasks())).toEqual(['t-a']);
    expect(restored.stats()).toMatchObject({ pending: 1, ready: 1, attemptsUsed: 1 });

    const retry = restored.claimNext(OWNER);
    if (retry === null) throw new Error('expected a retry claim');
    expect(retry.lease.fencingToken).toBeGreaterThan(fencingToken);
    const second = restored.start('t-a', OWNER, retry.lease.fencingToken);
    restored.complete('t-a', OWNER, second.lease?.fencingToken ?? 0, ['ev-a']);
    expect(restored.stats()).toMatchObject({ completed: 1 });
  });

  it('round-trips a running lease and rejects the old token after the lease is reclaimed', () => {
    const { scheduler, clock } = setup([task('t-a')], { maxConcurrency: 1 });
    const claim = scheduler.claimNext(OWNER);
    if (claim === null) throw new Error('expected a claim');
    const running = scheduler.start('t-a', OWNER, claim.lease.fencingToken);
    const runningToken = running.lease?.fencingToken ?? 0;
    const state = scheduler.exportState();
    expect(state.tasks[0]?.lease).toMatchObject({ owner: OWNER, fencingToken: runningToken });

    const restored = Scheduler.restore(state, OPTIONS, {
      clock,
      platform: 'linux' as NodeJS.Platform,
    });
    const renewed = restored.heartbeat('t-a', OWNER, runningToken);
    const renewedToken = renewed.lease?.fencingToken ?? 0;
    expect(renewedToken).toBeGreaterThan(runningToken);

    clock.advance(60_001);
    expect(restored.reconcile()).toEqual(['t-a']);
    clock.advance(1_000);
    const reclaimed = restored.claimNext(OWNER);
    if (reclaimed === null) throw new Error('expected a reclaimed lease');
    expect(reclaimed.lease.fencingToken).toBeGreaterThan(renewedToken);
    expect(caught(() => restored.start('t-a', OWNER, renewedToken))).toMatchObject({
      code: 'lease-invalid',
      reason: 'fencing-token',
    });
    expect(restored.start('t-a', OWNER, reclaimed.lease.fencingToken).status).toBe('running');
  });

  it('rejects a snapshot that drops fencing history for an expired unstarted lease', () => {
    const { scheduler, clock } = setup([task('t-a')], { maxConcurrency: 1 });
    const claimed = scheduler.claimNext(OWNER);
    if (claimed === null) throw new Error('expected a claim');
    clock.advance(60_001);
    expect(scheduler.reconcile()).toEqual(['t-a']);
    const state = scheduler.exportState();
    expect(state.tasks[0]?.status).toBe('ready');
    expect(state.tasks[0]?.attempts).toBe(0);
    expect(state.fencingTokens).toHaveLength(1);
    expect(() => Scheduler.restore({ ...state, fencingTokens: [] }, OPTIONS)).toThrow(
      /missing a task/,
    );

    const restored = Scheduler.restore(state, OPTIONS, { clock });
    const reclaimed = restored.claimNext(OWNER);
    if (reclaimed === null) throw new Error('expected a reclaimed claim');
    expect(reclaimed.lease.fencingToken).toBeGreaterThan(claimed.lease.fencingToken);
  });

  it('never reissues a token when a per-task fencing entry is rolled back but the high-water survives', () => {
    const { scheduler, clock } = setup([task('t-a')], { maxConcurrency: 1 });
    const issued: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const claimed = scheduler.claimNext(OWNER);
      if (claimed === null) throw new Error('expected a claim');
      issued.push(claimed.lease.fencingToken);
      scheduler.release('t-a', OWNER, claimed.lease.fencingToken);
    }
    const state = scheduler.exportState();
    const highest = Math.max(...issued);
    expect(state.fencingHighWater).toBe(highest);

    const restored = Scheduler.restore(
      { ...state, fencingTokens: [{ taskId: 't-a', fencingToken: 1 }] },
      OPTIONS,
      { clock },
    );
    const reclaimed = restored.claimNext(OWNER);
    if (reclaimed === null) throw new Error('expected a reclaimed claim');
    expect(reclaimed.lease.fencingToken).toBeGreaterThan(highest);
    expect(caught(() => restored.start('t-a', OWNER, issued[0] ?? 0))).toMatchObject({
      code: 'lease-invalid',
      reason: 'fencing-token',
    });
  });

  it('rejects a snapshot from another run, a future failure or a mismatched retry task', () => {
    const { scheduler } = setup([task('t-a')], { maxConcurrency: 1 });
    scheduler.readyTasks();
    const state = scheduler.exportState();
    expect(() =>
      Scheduler.restore({ ...state, runId: '8c9e6679-7425-40de-944b-e07fc1f90ae7' }, OPTIONS),
    ).toThrow(/another run/);
    expect(() =>
      Scheduler.restore(
        {
          ...state,
          failures: [
            {
              taskId: 't-a',
              failure: 'engine',
              reason: 'future',
              at: '2024-05-01T10:00:01.000Z',
            },
          ],
        },
        OPTIONS,
      ),
    ).toThrow(/newer than the snapshot/);
    expect(() =>
      Scheduler.restore(
        {
          ...state,
          retryAt: [{ taskId: 't-a', at: '2024-05-01T10:00:01.000Z' }],
        },
        OPTIONS,
      ),
    ).toThrow(/pending task/);
  });

  it('drops retry state when a failed dependency permanently blocks a pending task', () => {
    const { scheduler } = setup([
      task('t-a', { dependencies: ['t-b'] }),
      task('t-b', { status: 'failed', attempts: 1 }),
    ]);
    const state = scheduler.exportState();
    const restored = Scheduler.restore(
      {
        ...state,
        retryAt: [{ taskId: 't-a', at: '2024-05-01T10:00:01.000Z' }],
      },
      OPTIONS,
    );
    restored.reconcile();
    const exported = restored.exportState();
    expect(exported.tasks.find((entry) => entry.id === 't-a')?.status).toBe('blocked');
    expect(exported.retryAt).toEqual([]);
    expect(() => Scheduler.restore(exported, OPTIONS)).not.toThrow();
  });

  it('rejects a rolled-back fencing token and unknown or duplicate state references', () => {
    const { scheduler } = setup([task('t-a')], { maxConcurrency: 1 });
    const claim = scheduler.claimNext(OWNER);
    if (claim === null) throw new Error('expected a claim');
    const running = scheduler.start('t-a', OWNER, claim.lease.fencingToken);
    const state = scheduler.exportState();
    const token = running.lease?.fencingToken ?? 0;

    expect(() =>
      Scheduler.restore(
        { ...state, fencingTokens: [{ taskId: 't-a', fencingToken: token - 1 }] },
        OPTIONS,
      ),
    ).toThrow(/fencing state is inconsistent/);
    expect(() =>
      Scheduler.restore(
        {
          ...state,
          tasks: [{ ...state.tasks[0], status: 'pending', lease: undefined }],
          retryAt: [],
          fencingTokens: [{ taskId: 't-a', fencingToken: 1 }],
        },
        OPTIONS,
      ),
    ).toThrow(/fencing state is inconsistent/);
    expect(() => Scheduler.restore({ ...state, fencingTokens: [] }, OPTIONS)).toThrow(
      /missing a task/,
    );
    expect(() => Scheduler.restore({ ...state, fencingHighWater: 1 }, OPTIONS)).toThrow(
      /high-water is below a task token/,
    );
    expect(() =>
      Scheduler.restore(
        { ...state, fencingTokens: [{ taskId: 't-ghost', fencingToken: token }] },
        OPTIONS,
      ),
    ).toThrow(/unknown task/);
    expect(() =>
      Scheduler.restore(
        {
          ...state,
          fencingTokens: [
            { taskId: 't-a', fencingToken: token },
            { taskId: 't-a', fencingToken: token },
          ],
        },
        OPTIONS,
      ),
    ).toThrow(/repeats a task/);
  });
});

describe('Scheduler logical time', () => {
  it('clamps logical time to future task updates and restored state instead of poisoning every call', () => {
    const future = {
      ...task('t-a'),
      updatedAt: '2024-05-01T10:00:05.000Z',
    };
    const { scheduler } = setup([future]);
    expect(scheduler.stats()).toMatchObject({ ready: 1 });
    expect(scheduler.exportState().lastNow).toBe('2024-05-01T10:00:05.000Z');

    const state = scheduler.exportState();
    const resumed = Scheduler.restore(state, OPTIONS, { clock: new ManualClock(AT) });
    expect(resumed.stats()).toMatchObject({ ready: 1 });
    const claim = resumed.claimNext(OWNER);
    if (claim === null) throw new Error('expected a claim');
    expect(resumed.start('t-a', OWNER, claim.lease.fencingToken).status).toBe('running');
  });
});

describe('Scheduler random DAG properties', () => {
  it('never starts before dependencies, never exceeds the cap or conflict graph, and completes', () => {
    const random = (seed: number): (() => number) => {
      let value = seed >>> 0;
      return () => {
        value = (value * 1_664_525 + 1_013_904_223) >>> 0;
        return value / 2 ** 32;
      };
    };

    for (let seed = 1; seed <= 8; seed += 1) {
      const next = random(seed);
      const count = 12;
      const capacity = 1 + (seed % 4);
      const paths = ['src/a', 'src/b', 'src', 'docs', 'packages/core', 'packages/cli'];
      const tasks: Task[] = [];
      for (let index = 0; index < count; index += 1) {
        const dependencies: string[] = [];
        for (let prior = 0; prior < index; prior += 1) {
          if (next() < 0.22) dependencies.push(`t-${String(prior).padStart(2, '0')}`);
        }
        tasks.push(
          task(`t-${String(index).padStart(2, '0')}`, {
            dependencies,
            priority: Math.floor(next() * 6),
            maxAttempts: 2,
            writePaths: [paths[Math.floor(next() * paths.length)] ?? 'src'],
          }),
        );
      }
      const { scheduler, clock } = setup(tasks, {
        maxConcurrency: capacity,
        backoff: { baseMs: 1, maxMs: 8 },
      });
      const failedOnce = new Set<string>();
      const completed = new Set<string>();
      interface Running {
        readonly id: string;
        readonly owner: string;
        readonly token: number;
      }
      let running: Running[] = [];
      let guard = 0;
      while (scheduler.stats().completed < count && guard < 20_000) {
        guard += 1;
        while (running.length < capacity) {
          const active = scheduler
            .tasksInOrder()
            .filter((entry) => ['leased', 'running'].includes(entry.status));
          expect(active.length).toBeLessThanOrEqual(capacity);
          const claim = scheduler.claimNext(next() < 0.5 ? OWNER : 'executor-2');
          if (claim === null) break;
          for (const dependency of claim.task.dependencies) {
            expect(completed.has(dependency)).toBe(true);
          }
          for (const other of active) {
            for (const left of claim.task.writePaths) {
              for (const right of other.writePaths) {
                expect(overlap(left, right)).toBe(false);
              }
            }
          }
          const started = scheduler.start(
            claim.task.id,
            claim.lease.owner,
            claim.lease.fencingToken,
          );
          expect(started.status).toBe('running');
          running.push({
            id: started.id,
            owner: claim.lease.owner,
            token: started.lease?.fencingToken ?? 0,
          });
          expect(running.length).toBeLessThanOrEqual(capacity);
        }

        if (running.length === 0) {
          clock.advance(1 + Math.floor(next() * 4));
          continue;
        }

        const pool = [...running];
        const processCount = pool.length > 1 ? 1 + Math.floor(next() * (pool.length - 1)) : 1;
        const selected: Running[] = [];
        for (let index = 0; index < processCount && pool.length > 0; index += 1) {
          const selectedIndex = Math.floor(next() * pool.length);
          const [entry] = pool.splice(selectedIndex, 1);
          if (entry !== undefined) selected.push(entry);
        }
        for (const entry of selected) {
          if (!failedOnce.has(entry.id) && next() < 0.35) {
            failedOnce.add(entry.id);
            const result = scheduler.fail(entry.id, entry.owner, entry.token, 'engine');
            expect(result.retry).toBe(true);
          } else {
            scheduler.complete(entry.id, entry.owner, entry.token, [`ev-${entry.id}`]);
            completed.add(entry.id);
          }
        }
        running = running.filter((entry) => !selected.includes(entry));
        clock.advance(1 + Math.floor(next() * 4));
      }
      expect(guard).toBeLessThan(20_000);
      const final = scheduler.tasksInOrder();
      expect(final).toHaveLength(count);
      expect(final.every((entry) => entry.status === 'completed')).toBe(true);
      expect(completed.size).toBe(count);
    }
  });
});
