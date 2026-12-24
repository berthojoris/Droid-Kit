import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  NodeLockFs,
  RecoveryError,
  RunCancelStore,
  RunSupervisor,
  Scheduler,
  SchedulerError,
  WorkerRuntime,
  selectWorkerLane,
  taskSchema,
  type RecoveryScheduler,
  type RecoveryTask,
  type RecoveryWorker,
  type RecoveryWorkers,
  type Task,
} from '../../src/index.js';
import { FakeEngine, FakeNativeTask, ManualClock } from '../../src/testing/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = '2024-05-01T10:00:00.000Z';

const root = (): Promise<string> => mkdtemp(join(tmpdir(), 'omd-recovery-'));

const task = (id: string, status: Task['status'] = 'pending'): Task =>
  taskSchema.parse({
    schemaVersion: 1,
    id,
    runId: RUN_ID,
    title: `Task ${id}`,
    description: `Work for ${id}`,
    role: 'executor',
    status,
    dependencies: [],
    writePaths: [],
    acceptanceCriteria: [],
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    createdAt: AT,
    updatedAt: AT,
    evidenceIds: [],
  });

const recoveryTask = (id: string, status: Task['status']): RecoveryTask => ({ id, status });

const TERMINAL_TASKS = new Set(['completed', 'superseded', 'cancelled']);

class FakeScheduler implements RecoveryScheduler {
  readonly tasks: RecoveryTask[];
  readonly expired: readonly string[];
  reconcileCalls = 0;
  cancelCalls = 0;

  constructor(tasks: readonly RecoveryTask[], expired: readonly string[] = []) {
    this.tasks = [...tasks];
    this.expired = [...expired];
  }

  reconcile(): readonly string[] {
    this.reconcileCalls += 1;
    for (const id of this.expired) {
      const found = this.tasks.find((entry) => entry.id === id);
      if (found !== undefined && !TERMINAL_TASKS.has(found.status)) found.status = 'pending';
    }
    return [...this.expired];
  }

  tasksInOrder(): readonly RecoveryTask[] {
    return this.tasks.map((entry) => ({ ...entry }));
  }

  cancelAll(): readonly string[] {
    this.cancelCalls += 1;
    const changed: string[] = [];
    for (const entry of this.tasks) {
      if (
        TERMINAL_TASKS.has(entry.status) ||
        entry.status === 'failed' ||
        entry.status === 'blocked'
      ) {
        continue;
      }
      entry.status = 'cancelled';
      changed.push(entry.id);
    }
    return changed.sort();
  }
}

interface MutableWorker {
  workerId: string;
  status: RecoveryWorker['status'];
}

class FakeWorkers implements RecoveryWorkers {
  readonly recordsList: MutableWorker[];
  readonly reaped: readonly string[];
  reapCalls = 0;
  closeCalls = 0;
  closeReason: string | undefined;
  closeError: Error | undefined;
  onReap: (() => Promise<void>) | undefined;
  onClose: (() => Promise<void>) | undefined;

  constructor(records: readonly RecoveryWorker[] = [], reaped: readonly string[] = []) {
    this.recordsList = records.map((entry) => ({ ...entry }));
    this.reaped = [...reaped];
  }

  async reap(): Promise<readonly string[]> {
    this.reapCalls += 1;
    if (this.onReap !== undefined) await this.onReap();
    return this.reaped;
  }

  async close(reason: string): Promise<readonly { readonly workerId: string }[]> {
    this.closeCalls += 1;
    this.closeReason = reason;
    if (this.onClose !== undefined) await this.onClose();
    if (this.closeError !== undefined) throw this.closeError;
    const active = this.recordsList.filter((entry) => entry.status === 'working');
    for (const entry of active) entry.status = 'stopped';
    return active.map((entry) => ({ workerId: entry.workerId }));
  }

  records(): readonly RecoveryWorker[] {
    return this.recordsList;
  }
}

const supervisor = (
  runRoot: string,
  scheduler: RecoveryScheduler,
  workers: RecoveryWorkers,
  options: {
    readonly clock?: ManualClock;
    readonly pid?: number;
    readonly probe?: (
      pid: number,
    ) => Promise<{ state: 'alive'; startedAt: string | null } | { state: 'dead' }>;
    readonly ttlMs?: number;
  } = {},
): { supervisor: RunSupervisor; clock: ManualClock; fs: NodeLockFs } => {
  const clock = options.clock ?? new ManualClock(AT);
  const fs = new NodeLockFs();
  return {
    fs,
    clock,
    supervisor: new RunSupervisor({
      runRoot,
      runId: RUN_ID,
      fs,
      scheduler,
      workers,
      clock,
      pid: options.pid ?? 4242,
      hostname: 'test-host',
      processStartedAt: null,
      probe: options.probe ?? (() => Promise.resolve({ state: 'alive', startedAt: null })),
      ttlMs: options.ttlMs ?? 60_000,
    }),
  };
};

describe('RunCancelStore', () => {
  it('records the first stop durably, sanitizes the reason and never rewrites intent', async () => {
    const runRoot = await root();
    const fs = new NodeLockFs();
    const clock = new ManualClock(AT);
    const store = new RunCancelStore({ runRoot, runId: RUN_ID, fs, clock });

    const first = await store.request({ reason: 'stop\nnow', requestedBy: 'operator-1' });
    expect(first.reason).toBe('stop now');
    expect(first.requestedAt).toBe(AT);
    expect(await store.read()).toEqual(first);

    const second = await store.request({ reason: 'a different reason' });
    expect(second).toEqual(first);
    const onDisk: unknown = JSON.parse(await readFile(store.path, 'utf8'));
    expect(onDisk).toEqual(first);
    expect(await readFile(store.intentPath, 'utf8')).toBe('');
  });

  it('keeps the first intent when two stops race', async () => {
    const runRoot = await root();
    const store = new RunCancelStore({
      runRoot,
      runId: RUN_ID,
      fs: new NodeLockFs(),
      clock: new ManualClock(AT),
    });

    const [left, right] = await Promise.all([
      store.request({ reason: 'left stop' }),
      store.request({ reason: 'right stop' }),
    ]);
    const persisted = await store.read();
    expect(left.runId).toBe(RUN_ID);
    expect(right.runId).toBe(RUN_ID);
    expect(persisted).toBeDefined();
    expect(await store.read()).toEqual(persisted);
  });

  it('rejects an invalid requester and fails closed on corrupted or foreign records', async () => {
    const runRoot = await root();
    const fs = new NodeLockFs();
    const store = new RunCancelStore({ runRoot, runId: RUN_ID, fs, clock: new ManualClock(AT) });

    await expect(store.request({ requestedBy: 'bad\nid' })).rejects.toMatchObject({
      code: 'invalid-input',
    });

    await mkdir(runRoot, { recursive: true });
    await writeFile(store.path, '{not-json', 'utf8');
    await expect(store.read()).rejects.toMatchObject({ code: 'state-invalid' });
    await expect(store.request()).rejects.toMatchObject({ code: 'state-invalid' });

    await writeFile(
      store.path,
      JSON.stringify({
        schemaVersion: 1,
        runId: '8c9e6679-7425-40de-944b-e07fc1f90ae7',
        requestedAt: AT,
        requestedBy: 'user',
        reason: 'stop',
      }),
      'utf8',
    );
    await expect(store.read()).rejects.toMatchObject({ code: 'state-invalid' });

    await writeFile(store.intentPath, '', 'utf8');
    await writeFile(store.path, '{not-json', 'utf8');
    const fallback = await store.read();
    expect(fallback?.requestedBy).toBe('unknown');
    expect(fallback?.reason).toBe('stop intent recorded without metadata');
    await expect(store.request({ reason: 'must not overwrite' })).resolves.toEqual(fallback);
  });
});

describe('RunSupervisor', () => {
  it('prevents a second launch while the first claim is live, then allows it after release', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([recoveryTask('t-a', 'pending')]);
    const workers = new FakeWorkers();
    const first = supervisor(runRoot, scheduler, workers).supervisor;
    const second = supervisor(runRoot, scheduler, workers).supervisor;

    await first.acquire();
    await expect(second.acquire()).rejects.toMatchObject({ code: 'lock-held' });
    expect((await first.recover()).status).toBe('resumable');

    await first.release();
    await second.acquire();
    expect((await second.recover()).status).toBe('resumable');
    await second.release();
  });

  it('blocks an expired owner without reconciling, then recovers under a new fencing claim', async () => {
    const runRoot = await root();
    const clock = new ManualClock(AT);
    const scheduler = new FakeScheduler([recoveryTask('t-a', 'pending')]);
    const workers = new FakeWorkers();
    const old = supervisor(runRoot, scheduler, workers, {
      clock,
      pid: 999_999,
      probe: (pid) =>
        Promise.resolve(pid === 999_999 ? { state: 'dead' } : { state: 'alive', startedAt: null }),
      ttlMs: 1_000,
    }).supervisor;

    const oldLock = await old.acquire();
    clock.advance(2_000);
    await expect(old.acquire()).rejects.toMatchObject({ code: 'not-owner' });
    const expired = await old.recover();
    expect(expired.status).toBe('blocked');
    expect(expired.blockers).toContain('the run lock has expired');
    expect(scheduler.reconcileCalls).toBe(0);
    expect(workers.reapCalls).toBe(0);

    const next = supervisor(runRoot, scheduler, workers, {
      clock,
      pid: 4242,
      probe: (pid) =>
        Promise.resolve(pid === 999_999 ? { state: 'dead' } : { state: 'alive', startedAt: null }),
      ttlMs: 1_000,
    }).supervisor;
    const nextLock = await next.acquire();
    expect(nextLock.fencingToken).toBeGreaterThan(oldLock.fencingToken);
    expect((await next.recover()).status).toBe('resumable');
    await next.release();
  });

  it('reconciles a crash, reaps its stale worker and reports resumable work', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([recoveryTask('t-crash', 'running')], ['t-crash']);
    const workers = new FakeWorkers([], ['w-crash']);
    const current = supervisor(runRoot, scheduler, workers).supervisor;
    await current.acquire();

    const report = await current.recover();
    expect(report.status).toBe('resumable');
    expect(report.expiredTaskIds).toEqual(['t-crash']);
    expect(report.reapedWorkerIds).toEqual(['w-crash']);
    expect(report.activeTaskIds).toEqual([]);
    expect(report.remainingTaskIds).toEqual(['t-crash']);
    expect(scheduler.cancelCalls).toBe(0);
    await current.release();
  });

  it('reports an active task with no owned worker as ambiguous instead of resuming it', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([recoveryTask('t-orphan', 'running')]);
    const workers = new FakeWorkers();
    const current = supervisor(runRoot, scheduler, workers).supervisor;
    await current.acquire();

    const report = await current.recover();
    expect(report.status).toBe('blocked');
    expect(report.activeTaskIds).toEqual(['t-orphan']);
    expect(report.blockers).toContain('active tasks have no worker owned by this runtime');
    expect(scheduler.cancelCalls).toBe(0);
  });

  it('reports owned workers that are still active as busy', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([recoveryTask('t-busy', 'pending')]);
    const workers = new FakeWorkers([{ workerId: 'w-busy', status: 'working' }]);
    const current = supervisor(runRoot, scheduler, workers).supervisor;
    await current.acquire();

    const report = await current.recover();
    expect(report.status).toBe('busy');
    expect(report.activeWorkerIds).toEqual(['w-busy']);
    expect(report.blockers).toEqual(['1 owned worker(s) are still active']);
    expect(workers.closeCalls).toBe(0);
  });

  it('records stop intent before closing owned workers and cancels every unfinished task', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([
      recoveryTask('t-pending', 'pending'),
      recoveryTask('t-done', 'completed'),
    ]);
    const workers = new FakeWorkers([{ workerId: 'w-active', status: 'working' }]);
    const { supervisor: current } = supervisor(runRoot, scheduler, workers);
    let seen: unknown;
    workers.onClose = async () => {
      seen = await current.stopIntent.read();
    };

    const report = await current.cancel({ reason: 'user asked', requestedBy: 'chat' });
    expect(seen).toEqual(report.cancel);
    expect(report.status).toBe('cancelled');
    expect(report.cancel?.requestedBy).toBe('chat');
    expect(report.cancel?.reason).toBe('user asked');
    expect(workers.closeCalls).toBe(1);
    expect(workers.closeReason).toBe('run cancelled');
    expect(report.stoppedWorkerIds).toEqual(['w-active']);
    expect(report.cancelledTaskIds).toEqual(['t-pending']);
    expect(workers.records()[0]?.status).toBe('stopped');
    expect(scheduler.tasks.find((entry) => entry.id === 't-done')?.status).toBe('completed');

    const after = await current.recover();
    expect(after.status).toBe('cancelled');
    expect(after.cancel).toEqual(report.cancel);
    expect((await current.stopIntent.read())?.reason).toBe('user asked');
  });

  it('keeps cancellation terminal when an owned worker cannot be stopped', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([recoveryTask('t-a', 'pending')]);
    const workers = new FakeWorkers([{ workerId: 'w-a', status: 'working' }]);
    const { supervisor: current } = supervisor(runRoot, scheduler, workers);
    workers.closeError = new Error('worker close failed');

    const report = await current.cancel();
    expect(report.status).toBe('cancelled');
    expect(report.blockers).toContain('owned workers could not be stopped');
    expect(scheduler.cancelCalls).toBe(1);
    expect(await current.stopIntent.read()).toBeDefined();
  });

  it('turns a stop that races recovery into cancellation before reporting resumable', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([recoveryTask('t-a', 'pending')]);
    const workers = new FakeWorkers();
    const { supervisor: current } = supervisor(runRoot, scheduler, workers);
    await current.acquire();
    workers.onReap = async () => {
      await current.stopIntent.request({ reason: 'stop during recovery' });
    };

    const report = await current.recover();
    expect(report.status).toBe('cancelled');
    expect(report.cancel?.reason).toBe('stop during recovery');
    expect(scheduler.cancelCalls).toBe(1);
  });

  it('treats a per-task cancelled worker as finished scheduler work', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([recoveryTask('t-cancelled', 'cancelled')]);
    const workers = new FakeWorkers();
    const { supervisor: current } = supervisor(runRoot, scheduler, workers);
    await current.acquire();

    const report = await current.recover();
    expect(report.status).toBe('completed');
    expect(report.remainingTaskIds).toEqual([]);
    expect(report.blockers).toEqual([]);
  });

  it('honours a stop recorded before a crash even when no lock was reacquired', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([recoveryTask('t-a', 'running')]);
    const workers = new FakeWorkers();
    const { supervisor: current } = supervisor(runRoot, scheduler, workers);
    await current.stopIntent.request({ reason: 'stop before crash' });

    const report = await current.recover();
    expect(report.status).toBe('cancelled');
    expect(report.cancel?.reason).toBe('stop before crash');
    expect(scheduler.cancelCalls).toBe(1);
    expect(workers.reapCalls).toBe(0);
  });

  it('classifies a scheduler invariant failure as state-invalid', async () => {
    const runRoot = await root();
    const scheduler: RecoveryScheduler = {
      reconcile() {
        throw new SchedulerError('state-invalid', 'clock precedes task update');
      },
      tasksInOrder: () => [],
      cancelAll: () => [],
    };
    const workers = new FakeWorkers();
    const { supervisor: current } = supervisor(runRoot, scheduler, workers);
    await current.acquire();

    await expect(current.recover()).rejects.toMatchObject({ code: 'state-invalid' });
  });

  it('refuses to reconcile without a claim', async () => {
    const runRoot = await root();
    const scheduler = new FakeScheduler([recoveryTask('t-a', 'pending')]);
    const workers = new FakeWorkers();
    const { supervisor: current } = supervisor(runRoot, scheduler, workers);

    const report = await current.recover();
    expect(report.status).toBe('blocked');
    expect(report.blockers).toContain('no run lock is held by this supervisor');
    expect(scheduler.reconcileCalls).toBe(0);
    expect(workers.reapCalls).toBe(0);
  });

  it('rejects a relative run root and an invalid run id at the boundary', () => {
    const fs = new NodeLockFs();
    const scheduler = new FakeScheduler([]);
    const workers = new FakeWorkers();
    expect(
      () =>
        new RunSupervisor({
          runRoot: 'relative/run',
          runId: RUN_ID,
          fs,
          scheduler,
          workers,
        }),
    ).toThrow(RecoveryError);
    expect(
      () =>
        new RunSupervisor({
          runRoot: process.cwd(),
          runId: 'not-a-uuid',
          fs,
          scheduler,
          workers,
        }),
    ).toThrow(RecoveryError);
  });
});

describe('RunSupervisor with a real scheduler and worker runtime', () => {
  const options = {
    maxConcurrency: 2,
    leaseTtlMs: 60_000,
    backoff: { baseMs: 1_000, maxMs: 8_000 },
  } as const;

  const planFor = (entry: Task) => ({
    lane: selectWorkerLane(entry),
    cwd: 'C:\\repo',
    allowedTools: ['Read', 'Grep', 'Edit'],
    timeoutMs: 60_000,
    promptRef: `prompts/${entry.id}.md`,
  });

  const runtimeFor = (
    entries: readonly Task[],
    clock: ManualClock,
  ): {
    scheduler: Scheduler;
    runtime: WorkerRuntime;
    engine: FakeEngine;
    native: FakeNativeTask;
  } => {
    const scheduler = new Scheduler(entries, options, { clock, platform: 'linux' });
    const engine = new FakeEngine({ backend: 'sdk', clock });
    const native = new FakeNativeTask({ clock });
    let workerCounter = 0;
    const runtime = new WorkerRuntime({
      scheduler,
      engine,
      nativeTasks: native,
      clock,
      runtimeId: 'rt-recovery',
      heartbeatIntervalMs: 30_000,
      newMessageId: () => randomUUID(),
      newWorkerId: () => {
        workerCounter += 1;
        return `w-${String(workerCounter)}`;
      },
    });
    return { scheduler, runtime, engine, native };
  };

  it('interrupts only its own active worker when a user stops the run', async () => {
    const runRoot = await root();
    const clock = new ManualClock(AT);
    const onlyTask = task('t-cancel');
    const { scheduler, runtime } = runtimeFor([onlyTask], clock);
    const record = await runtime.dispatch(planFor);
    if (record === null) throw new Error('expected a dispatched worker');

    const { supervisor: current } = supervisor(runRoot, scheduler, runtime, { clock });
    const report = await current.cancel({ reason: 'stop the run', requestedBy: 'user' });

    expect(report.status).toBe('cancelled');
    expect(report.stoppedWorkerIds).toEqual([record.workerId]);
    expect(runtime.record(record.workerId).status).toBe('stopped');
    expect(scheduler.tasksInOrder()[0]?.status).toBe('cancelled');
    expect((await runtime.wait(record.workerId)).status).toBe('stopped');
    expect(report.cancel?.reason).toBe('stop the run');
  });

  it('reaps a worker after its lease expires and leaves the run resumable', async () => {
    const runRoot = await root();
    const clock = new ManualClock(AT);
    const onlyTask = task('t-reap');
    const { scheduler, runtime } = runtimeFor([onlyTask], clock);
    const record = await runtime.dispatch(planFor);
    if (record === null) throw new Error('expected a dispatched worker');

    clock.advance(120_000);
    const { supervisor: current } = supervisor(runRoot, scheduler, runtime, { clock });
    await current.acquire();
    const report = await current.recover();

    expect(report.status).toBe('resumable');
    expect(runtime.record(record.workerId).status).toBe('stale');
    expect(report.activeTaskIds).toEqual([]);
    expect(report.activeWorkerIds).toEqual([]);
    await current.release();
    await runtime.close();
  });
});
