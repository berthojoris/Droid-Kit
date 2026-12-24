import { describe, expect, it } from 'vitest';

import {
  Mailbox,
  Scheduler,
  WorkerRuntime,
  nativeTaskSpecSchema,
  selectWorkerLane,
  taskSchema,
  type AgentSpec,
  type EngineEvent,
  type EnginePort,
  type NativeTaskRef,
  type SessionRef,
  type Task,
  type WorkerRecord,
} from '../../src/index.js';
import { FakeEngine, FakeNativeTask, ManualClock } from '../../src/testing/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = '2024-05-01T10:00:00.000Z';
const OPTIONS = {
  maxConcurrency: 2,
  leaseTtlMs: 60_000,
  backoff: { baseMs: 1_000, maxMs: 8_000 },
} as const;

const task = (
  id: string,
  overrides: {
    readonly role?: Task['role'];
    readonly writePaths?: readonly string[];
    readonly dependencies?: readonly string[];
    readonly maxAttempts?: number;
  } = {},
): Task =>
  taskSchema.parse({
    schemaVersion: 1,
    id,
    runId: RUN_ID,
    title: `Task ${id}`,
    description: `Work for ${id}`,
    role: overrides.role ?? 'executor',
    status: 'pending',
    dependencies: overrides.dependencies ?? [],
    writePaths: overrides.writePaths ?? [],
    acceptanceCriteria: [],
    priority: 0,
    attempts: 0,
    maxAttempts: overrides.maxAttempts ?? 3,
    createdAt: AT,
    updatedAt: AT,
    evidenceIds: [],
  });

class CountingEngine implements EnginePort {
  readonly backend;
  readonly interrupts: SessionRef[] = [];

  constructor(private readonly inner: FakeEngine) {
    this.backend = inner.backend;
  }

  discover(): ReturnType<EnginePort['discover']> {
    return this.inner.discover();
  }

  start(spec: AgentSpec, signal: AbortSignal): Promise<SessionRef> {
    return this.inner.start(spec, signal);
  }

  resume(ref: SessionRef, spec: AgentSpec, signal: AbortSignal): Promise<SessionRef> {
    return this.inner.resume(ref, spec, signal);
  }

  events(ref: SessionRef, signal: AbortSignal): AsyncIterable<EngineEvent> {
    return this.inner.events(ref, signal);
  }

  async interrupt(ref: SessionRef): Promise<void> {
    this.interrupts.push(ref);
    return this.inner.interrupt(ref);
  }
}

const uuid = (value: number): string =>
  `00000000-0000-4000-8000-${value.toString().padStart(12, '0')}`;

const flush = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

interface Harness {
  readonly clock: ManualClock;
  readonly scheduler: Scheduler;
  readonly engine: CountingEngine;
  readonly fakeEngine: FakeEngine;
  readonly native: FakeNativeTask;
  readonly runtime: WorkerRuntime;
  messageId(): string;
  workerId(): string;
}

const setup = (
  tasks: readonly Task[],
  runtimeId = 'rt-test',
  options: { readonly mailboxLimit?: number } = {},
): Harness => {
  const clock = new ManualClock(AT);
  const scheduler = new Scheduler(tasks, OPTIONS, { clock, platform: 'linux' });
  const fakeEngine = new FakeEngine({ backend: 'sdk', clock });
  const engine = new CountingEngine(fakeEngine);
  const native = new FakeNativeTask({ clock });
  let messageCounter = 0;
  let workerCounter = 0;
  const runtime = new WorkerRuntime({
    scheduler,
    engine,
    nativeTasks: native,
    clock,
    runtimeId,
    heartbeatIntervalMs: 10_000,
    ...(options.mailboxLimit === undefined ? {} : { mailboxLimit: options.mailboxLimit }),
    newMessageId: () => {
      messageCounter += 1;
      return uuid(messageCounter);
    },
    newWorkerId: () => {
      workerCounter += 1;
      return `w-${String(workerCounter)}`;
    },
  });
  return {
    clock,
    scheduler,
    engine,
    fakeEngine,
    native,
    runtime,
    messageId: () => {
      messageCounter += 1;
      return uuid(messageCounter);
    },
    workerId: () => {
      workerCounter += 1;
      return `w-${String(workerCounter)}`;
    },
  };
};

const planFor = (task: Task) => ({
  lane: selectWorkerLane(task),
  cwd: 'C:\\repo',
  allowedTools: task.role === 'executor' ? ['Read', 'Grep', 'Edit'] : ['Read', 'Grep'],
  timeoutMs: 60_000,
  promptRef: `prompts/${task.id}.md`,
});

const engineHandle = (record: WorkerRecord): { session: SessionRef; backend: string } => {
  if (record.handle?.kind !== 'engine') throw new Error('expected an engine handle');
  return { session: record.handle.session, backend: record.backend };
};

const nativeHandle = (record: WorkerRecord): NativeTaskRef => {
  if (record.handle?.kind !== 'native-task') throw new Error('expected a native Task handle');
  return record.handle.task;
};

describe('worker runtime lanes', () => {
  it('completes one native read-only task and one isolated engine task', async () => {
    const harness = setup([
      task('t-read', { role: 'explore' }),
      task('t-write', { writePaths: ['src'] }),
    ]);
    const read = await harness.runtime.dispatch(planFor);
    const write = await harness.runtime.dispatch(planFor);
    expect(read).not.toBeNull();
    expect(write).not.toBeNull();
    if (read === null || write === null) return;

    expect(read.lane).toBe('native-task');
    expect(read.backend).toBe('native-task');
    expect(write.lane).toBe('engine');
    expect(write.backend).toBe('sdk');
    expect(harness.scheduler.stats().active).toBe(2);

    const nativeRef = nativeHandle(read);
    const session = engineHandle(write).session;
    harness.native.finish(nativeRef, 'pass', ['ev-read']);
    harness.fakeEngine.finish(session, 'pass');

    const [readOutcome, writeOutcome] = await Promise.all([
      harness.runtime.wait(read.workerId),
      harness.runtime.wait(write.workerId),
    ]);
    expect(readOutcome).toMatchObject({ status: 'reported', mailboxRecorded: true });
    expect(writeOutcome).toMatchObject({ status: 'reported', mailboxRecorded: true });

    const byId = new Map(harness.scheduler.tasksInOrder().map((entry) => [entry.id, entry]));
    expect(byId.get('t-read')?.status).toBe('reported');
    expect(byId.get('t-read')?.evidenceIds).toEqual(['ev-read']);
    expect(byId.get('t-write')?.status).toBe('reported');

    const records = harness.runtime.records();
    expect(records.map((record) => record.status)).toEqual(['reported', 'reported']);
    expect(records[0]?.report?.status).toBe('pass');
    expect(records[1]?.report?.status).toBe('pass');

    const readRecord = harness.runtime.record(read.workerId);
    const writeRecord = harness.runtime.record(write.workerId);
    harness.scheduler.complete('t-read', read.workerId, readRecord.lease?.fencingToken ?? 0, [
      'ev-read',
    ]);
    harness.scheduler.complete('t-write', write.workerId, writeRecord.lease?.fencingToken ?? 0);
    const completed = new Map(
      harness.scheduler.tasksInOrder().map((entry) => [entry.id, entry.status]),
    );
    expect(completed.get('t-read')).toBe('completed');
    expect(completed.get('t-write')).toBe('completed');

    const messages = harness.runtime.mailbox.list();
    expect(messages.map((message) => message.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const types = messages.map((message) => message.type);
    expect(types.filter((type) => type === 'assign')).toHaveLength(2);
    expect(types.filter((type) => type === 'ack')).toHaveLength(2);
    expect(types.filter((type) => type === 'heartbeat')).toHaveLength(2);
    expect(types.filter((type) => type === 'report')).toHaveLength(2);
    for (const workerId of [read.workerId, write.workerId]) {
      expect(
        messages.filter((message) => message.workerId === workerId).map((message) => message.type),
      ).toEqual(['assign', 'ack', 'heartbeat', 'report']);
    }
    expect(harness.runtime.mailbox.pending('leader')).toHaveLength(6);
    const leaderMessages = harness.runtime.mailbox.pending('leader');
    for (const message of leaderMessages) {
      harness.runtime.mailbox.ack('leader', message.messageId);
    }
    expect(harness.runtime.mailbox.pending('leader')).toEqual([]);
  });

  it('selects the native lane only for read-only tasks without write paths', () => {
    expect(selectWorkerLane(task('t-explore', { role: 'explore' }))).toBe('native-task');
    expect(selectWorkerLane(task('t-executor'))).toBe('engine');
    expect(
      selectWorkerLane(task('t-planner-write', { role: 'planner', writePaths: ['src'] })),
    ).toBe('engine');
  });

  it('rejects a native plan for a writer or for a read-only role with a write tool', async () => {
    const writer = setup([task('t-write', { writePaths: ['src'] })]);
    await expect(
      writer.runtime.dispatch((entry) => ({
        ...planFor(entry),
        lane: 'native-task' as const,
        allowedTools: ['Read'],
      })),
    ).rejects.toMatchObject({ code: 'lane-rejected' });
    expect(writer.runtime.records()).toEqual([]);
    expect(writer.scheduler.tasksInOrder()[0]?.status).toBe('ready');
    expect(writer.runtime.mailbox.list()).toEqual([]);

    const reader = setup([task('t-read', { role: 'explore' })]);
    await expect(
      reader.runtime.dispatch((entry) => ({
        ...planFor(entry),
        lane: 'native-task' as const,
        allowedTools: ['Read', 'Write'],
      })),
    ).rejects.toMatchObject({ code: 'invalid-input' });
    expect(reader.scheduler.tasksInOrder()[0]?.status).toBe('ready');

    const readOnlyWriter = setup([task('t-read-write', { role: 'explore', writePaths: ['src'] })]);
    await expect(
      readOnlyWriter.runtime.dispatch((entry) => ({
        ...planFor(entry),
        lane: 'native-task' as const,
      })),
    ).rejects.toMatchObject({ code: 'lane-rejected' });
    expect(readOnlyWriter.scheduler.tasksInOrder()[0]?.status).toBe('ready');

    const readOnlyEngine = setup([task('t-read-engine', { role: 'planner', writePaths: ['src'] })]);
    await expect(
      readOnlyEngine.runtime.dispatch((entry) => ({
        ...planFor(entry),
        lane: 'engine' as const,
      })),
    ).rejects.toMatchObject({ code: 'lane-rejected' });
    expect(readOnlyEngine.scheduler.tasksInOrder()[0]?.status).toBe('ready');
  });
});

describe('worker heartbeat and stale reaping', () => {
  it('renews a lease on heartbeat so a live worker is not reaped', async () => {
    const harness = setup([task('t-write', { writePaths: ['src'] })]);
    const worker = await harness.runtime.dispatch(planFor);
    if (worker === null) throw new Error('expected a worker');
    await flush();
    const before = harness.runtime.record(worker.workerId).lease;
    expect(before).toBeDefined();
    harness.clock.advance(30_000);
    const after = harness.runtime.heartbeat(worker.workerId);
    expect(after.lease?.fencingToken).toBeGreaterThan(before?.fencingToken ?? 0);
    expect(Date.parse(after.lease?.expiresAt ?? '')).toBeGreaterThan(
      Date.parse(before?.expiresAt ?? ''),
    );
    harness.clock.advance(40_000);
    expect(await harness.runtime.reap()).toEqual([]);
    expect(harness.runtime.record(worker.workerId).status).toBe('working');
    expect(harness.engine.interrupts).toEqual([]);
    const heartbeat = harness.runtime.mailbox
      .list()
      .filter((message) => message.type === 'heartbeat')
      .at(-1);
    expect(heartbeat).toMatchObject({
      from: worker.workerId,
      to: 'leader',
      fencingToken: after.lease?.fencingToken,
    });
    harness.fakeEngine.finish(engineHandle(worker).session, 'pass');
    expect((await harness.runtime.wait(worker.workerId)).status).toBe('reported');
  });

  it('reaps a stale worker, interrupts only its own session, and retries the task', async () => {
    const harness = setup([task('t-write', { writePaths: ['src'] })]);
    const first = await harness.runtime.dispatch(planFor);
    if (first === null) throw new Error('expected a worker');
    const firstToken = first.lease?.fencingToken ?? 0;
    harness.clock.advance(61_000);
    expect(await harness.runtime.reap()).toEqual([first.workerId]);
    expect(harness.engine.interrupts).toHaveLength(1);
    expect(harness.runtime.record(first.workerId).status).toBe('stale');
    expect(await harness.runtime.wait(first.workerId)).toMatchObject({ status: 'stale' });
    expect(
      harness.runtime.mailbox.list().filter((message) => message.type === 'stop'),
    ).toHaveLength(1);
    const taskAfter = harness.scheduler.tasksInOrder().find((entry) => entry.id === 't-write');
    expect(taskAfter?.status).toBe('pending');
    expect(taskAfter?.attempts).toBe(1);
    harness.clock.advance(1_000);

    const second = await harness.runtime.dispatch(planFor);
    if (second === null) throw new Error('expected a retried worker');
    expect(second.lease?.fencingToken ?? 0).toBeGreaterThan(firstToken);
    harness.fakeEngine.finish(engineHandle(second).session, 'pass');
    expect((await harness.runtime.wait(second.workerId)).status).toBe('reported');
    const secondRecord = harness.runtime.record(second.workerId);
    harness.scheduler.complete('t-write', second.workerId, secondRecord.lease?.fencingToken ?? 0);
    expect(harness.scheduler.tasksInOrder().find((entry) => entry.id === 't-write')?.status).toBe(
      'completed',
    );
  });

  it('does not retry a non-retryable engine error', async () => {
    const harness = setup([task('t-write', { writePaths: ['src'] })]);
    const worker = await harness.runtime.dispatch(planFor);
    if (worker === null) throw new Error('expected a worker');
    const session = engineHandle(worker).session;
    harness.fakeEngine.enqueue(session, {
      schemaVersion: 1,
      eventId: uuid(9001),
      at: AT,
      type: 'error',
      code: 'authentication',
      message: 'authentication failed',
      retryable: false,
    });
    await harness.fakeEngine.interrupt(session);
    const outcome = await harness.runtime.wait(worker.workerId);
    expect(outcome).toMatchObject({
      status: 'failed',
      failure: 'unknown',
      retry: false,
      mailboxRecorded: true,
    });
    expect(harness.scheduler.tasksInOrder().find((entry) => entry.id === 't-write')?.status).toBe(
      'failed',
    );
  });

  it('reaps a stale native worker and stops only its own native Task', async () => {
    const harness = setup([task('t-read', { role: 'explore' })]);
    const worker = await harness.runtime.dispatch(planFor);
    if (worker === null) throw new Error('expected a worker');
    harness.clock.advance(61_000);
    expect(await harness.runtime.reap()).toEqual([worker.workerId]);
    expect(harness.native.stoppedTaskIds).toEqual(['t-read']);
    expect(harness.engine.interrupts).toEqual([]);
    expect(harness.runtime.record(worker.workerId).status).toBe('stale');
    expect((await harness.runtime.wait(worker.workerId)).status).toBe('stale');
    expect(harness.scheduler.tasksInOrder().find((entry) => entry.id === 't-read')?.status).toBe(
      'pending',
    );

    harness.clock.advance(1_000);
    const retry = await harness.runtime.dispatch(planFor);
    if (retry === null) throw new Error('expected a retry worker');
    expect(retry.lane).toBe('native-task');
    harness.native.finish(nativeHandle(retry), 'pass', ['ev-retry']);
    const retryOutcome = await harness.runtime.wait(retry.workerId);
    expect(retryOutcome).toMatchObject({ status: 'reported', mailboxRecorded: true });
    expect(harness.scheduler.tasksInOrder().find((entry) => entry.id === 't-read')?.status).toBe(
      'reported',
    );
    expect(harness.native.stoppedTaskIds).toEqual(['t-read']);
  });

  it('refuses to dispatch when the mailbox cannot hold a full worker exchange', async () => {
    const harness = setup([task('t-read', { role: 'explore' })], 'rt-test', { mailboxLimit: 3 });
    await expect(harness.runtime.dispatch(planFor)).rejects.toMatchObject({
      code: 'mailbox-full',
    });
    expect(harness.runtime.records()).toEqual([]);
    expect(harness.runtime.mailbox.size).toBe(0);
    expect(harness.scheduler.tasksInOrder()[0]?.status).toBe('pending');
  });

  it('closes the runtime, stops active workers and refuses new dispatch', async () => {
    const harness = setup([
      task('t-read', { role: 'explore' }),
      task('t-write', { writePaths: ['src'] }),
    ]);
    const read = await harness.runtime.dispatch(planFor);
    const write = await harness.runtime.dispatch(planFor);
    if (read === null || write === null) throw new Error('expected two workers');
    const outcomes = await harness.runtime.close('test shutdown');
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['stopped', 'stopped']);
    expect(harness.native.stoppedTaskIds).toEqual(['t-read']);
    expect(harness.engine.interrupts).toHaveLength(1);
    expect(harness.scheduler.tasksInOrder().map((entry) => entry.status)).toEqual([
      'cancelled',
      'cancelled',
    ]);
    await expect(harness.runtime.dispatch(planFor)).rejects.toMatchObject({
      code: 'runtime-closed',
    });
  });

  it('does not let a second runtime stop or wait on a foreign worker', async () => {
    const harness = setup([task('t-write', { writePaths: ['src'] })]);
    const worker = await harness.runtime.dispatch(planFor);
    if (worker === null) throw new Error('expected a worker');
    const foreign = new WorkerRuntime({
      scheduler: harness.scheduler,
      engine: harness.engine,
      nativeTasks: harness.native,
      clock: harness.clock,
      runtimeId: 'rt-foreign',
      heartbeatIntervalMs: 10_000,
      newMessageId: () => harness.messageId(),
      newWorkerId: () => harness.workerId(),
    });
    await expect(foreign.stop(worker.workerId)).rejects.toMatchObject({
      code: 'unknown-worker',
    });
    await expect(foreign.wait(worker.workerId)).rejects.toMatchObject({
      code: 'unknown-worker',
    });
    expect(harness.engine.interrupts).toEqual([]);
    expect(['started', 'working']).toContain(harness.runtime.record(worker.workerId).status);

    harness.fakeEngine.finish(engineHandle(worker).session, 'pass');
    expect((await harness.runtime.wait(worker.workerId)).status).toBe('reported');
  });

  it('stops an owned worker once, cancels its task and does not re-interrupt it', async () => {
    const harness = setup([task('t-read', { role: 'explore' })]);
    const worker = await harness.runtime.dispatch(planFor);
    if (worker === null) throw new Error('expected a worker');
    const outcome = await harness.runtime.stop(worker.workerId, 'operator stop');
    expect(outcome).toMatchObject({ status: 'stopped', failure: 'cancelled' });
    expect(harness.native.stoppedTaskIds).toEqual(['t-read']);
    expect(harness.scheduler.tasksInOrder().find((entry) => entry.id === 't-read')?.status).toBe(
      'cancelled',
    );
    expect(harness.runtime.record(worker.workerId).status).toBe('stopped');
    const again = await harness.runtime.stop(worker.workerId, 'operator stop');
    expect(again).toMatchObject({ status: 'stopped', failure: 'cancelled' });
    expect(harness.native.stoppedTaskIds).toEqual(['t-read']);
  });

  it('times out a stalled worker and records a retryable failure', async () => {
    const harness = setup([task('t-read', { role: 'explore' })]);
    const worker = await harness.runtime.dispatch((entry) => ({
      ...planFor(entry),
      timeoutMs: 25,
    }));
    if (worker === null) throw new Error('expected a worker');
    const outcome = await harness.runtime.wait(worker.workerId);
    expect(outcome).toMatchObject({
      status: 'failed',
      failure: 'timeout',
      retry: true,
      mailboxRecorded: true,
    });
    expect(
      harness.runtime.mailbox.list().filter((message) => message.type === 'block'),
    ).toHaveLength(1);
    const after = harness.scheduler.tasksInOrder().find((entry) => entry.id === 't-read');
    expect(after?.status).toBe('pending');
    expect(harness.native.stoppedTaskIds).toEqual(['t-read']);
    expect(harness.runtime.record(worker.workerId).status).toBe('stopped');
  });
});

describe('mailbox', () => {
  const mailbox = (limit = 8) =>
    new Mailbox({
      runId: RUN_ID,
      clock: new ManualClock(AT),
      limit,
      newMessageId: (() => {
        let counter = 0;
        return () => {
          counter += 1;
          return uuid(counter);
        };
      })(),
    });

  it('orders messages, enforces direction and makes a duplicate id idempotent', () => {
    const box = mailbox();
    const assign = box.send({
      type: 'assign',
      from: 'leader',
      to: 'w-1',
      workerId: 'w-1',
      taskId: 't-a',
      lane: 'native-task',
      fencingToken: 1,
    });
    expect(assign.sequence).toBe(1);
    const duplicate = box.send({
      type: 'assign',
      from: 'leader',
      to: 'w-1',
      workerId: 'w-1',
      taskId: 't-a',
      lane: 'native-task',
      fencingToken: 1,
      messageId: assign.messageId,
    });
    expect(duplicate.sequence).toBe(1);
    expect(() =>
      box.send({
        type: 'assign',
        from: 'leader',
        to: 'w-1',
        workerId: 'w-1',
        taskId: 't-a',
        lane: 'native-task',
        fencingToken: 2,
        messageId: assign.messageId,
      }),
    ).toThrow(/already used/);
    expect(() =>
      box.send({
        type: 'stop',
        from: 'w-1',
        to: 'w-1',
        workerId: 'w-1',
        reason: 'wrong direction',
      }),
    ).toThrow(/leader/);
    expect(box.pending('w-1')).toHaveLength(1);
    expect(box.pending('leader')).toEqual([]);
  });

  it('round-trips a snapshot and rejects a foreign or non-contiguous state', () => {
    const box = mailbox();
    box.send({
      type: 'assign',
      from: 'leader',
      to: 'w-1',
      workerId: 'w-1',
      taskId: 't-a',
      lane: 'native-task',
      fencingToken: 1,
    });
    box.send({
      type: 'ack',
      from: 'w-1',
      to: 'leader',
      workerId: 'w-1',
      taskId: 't-a',
      fencingToken: 1,
    });
    const leader = box.pending('leader')[0];
    if (leader === undefined) throw new Error('expected a leader message');
    box.ack('leader', leader.messageId);
    const restored = Mailbox.restore(box.exportState(), {
      runId: RUN_ID,
      clock: new ManualClock(AT),
    });
    expect(restored.list()).toEqual(box.list());
    expect(restored.pending('leader')).toEqual([]);

    expect(() =>
      Mailbox.restore(box.exportState(), {
        runId: '8c9e6679-7425-40de-944b-e07fc1f90ae7',
        clock: new ManualClock(AT),
      }),
    ).toThrow(/different run/);
    const mixed = {
      ...box.exportState(),
      messages: box
        .exportState()
        .messages.map((message, index) =>
          index === 0 ? { ...message, runId: '8c9e6679-7425-40de-944b-e07fc1f90ae7' } : message,
        ),
    };
    expect(() =>
      Mailbox.restore(mixed, {
        runId: RUN_ID,
        clock: new ManualClock(AT),
      }),
    ).toThrow(/message belongs to a different run/);
    const tampered = box.exportState();
    expect(() =>
      Mailbox.restore(
        {
          ...tampered,
          messages: tampered.messages.map((message, index) =>
            index === 1 ? { ...message, sequence: 3 } : message,
          ),
        },
        { runId: RUN_ID, clock: new ManualClock(AT) },
      ),
    ).toThrow(/contiguous/);
  });

  it('rejects a full mailbox and an ack for another participant', () => {
    const box = mailbox(2);
    box.send({
      type: 'assign',
      from: 'leader',
      to: 'w-1',
      workerId: 'w-1',
      taskId: 't-a',
      lane: 'native-task',
      fencingToken: 1,
    });
    box.send({
      type: 'stop',
      from: 'leader',
      to: 'w-1',
      workerId: 'w-1',
      reason: 'done',
    });
    expect(() =>
      box.send({
        type: 'ack',
        from: 'w-1',
        to: 'leader',
        workerId: 'w-1',
        taskId: 't-a',
        fencingToken: 1,
      }),
    ).toThrow(/limit/);
    const assign = box.list()[0];
    if (assign === undefined) throw new Error('expected an assign');
    expect(() => {
      box.ack('leader', assign.messageId);
    }).toThrow(/another participant/);
    box.ack('w-1', assign.messageId);
    expect(box.pending('w-1')).toHaveLength(1);
  });

  it('does not let a caller mutate stored message arrays', () => {
    const box = mailbox();
    box.send({
      type: 'report',
      from: 'w-1',
      to: 'leader',
      workerId: 'w-1',
      taskId: 't-a',
      status: 'pass',
      evidenceIds: ['ev-a'],
    });
    const message = box.pending('leader')[0];
    if (message === undefined || message.type !== 'report') throw new Error('expected a report');
    message.evidenceIds.push('ev-forged');
    expect(box.pending('leader')[0]).toMatchObject({ evidenceIds: ['ev-a'] });
    expect(box.exportState().messages[0]).toMatchObject({ evidenceIds: ['ev-a'] });
  });

  it('keeps the native Task request read-only', () => {
    const base = {
      schemaVersion: 1,
      runId: RUN_ID,
      taskId: 't-a',
      role: 'explore',
      cwd: 'C:\\repo',
      timeoutMs: 1_000,
      promptRef: 'prompt.md',
      policy: 'read-only',
    } as const;
    expect(() =>
      nativeTaskSpecSchema.parse({
        ...base,
        allowedTools: ['Read', 'Edit'],
      }),
    ).toThrow(/Edit/);
    expect(() =>
      nativeTaskSpecSchema.parse({
        ...base,
        allowedTools: ['Read', 'mcp__filesystem__write_file'],
      }),
    ).toThrow(/mcp__filesystem__write_file/);
    expect(
      nativeTaskSpecSchema.parse({
        ...base,
        allowedTools: ['Read', 'Grep', 'WebSearch'],
      }).allowedTools,
    ).toEqual(['Read', 'Grep', 'WebSearch']);
  });
});
