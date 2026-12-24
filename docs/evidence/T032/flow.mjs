import {
  Mailbox,
  Scheduler,
  WorkerRuntime,
  selectWorkerLane,
  taskSchema,
} from '../../../packages/core/dist/index.js';
import {
  FakeEngine,
  FakeNativeTask,
  ManualClock,
} from '../../../packages/core/dist/testing/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = '2024-05-01T10:00:00.000Z';
const OPTIONS = {
  maxConcurrency: 2,
  leaseTtlMs: 60_000,
  backoff: { baseMs: 1_000, maxMs: 8_000 },
};

const uuid = (value) =>
  `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`;

const flush = () => new Promise((resolve) => setImmediate(resolve));

const task = (id, overrides = {}) =>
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
    maxAttempts: 3,
    createdAt: AT,
    updatedAt: AT,
    evidenceIds: [],
  });

class CountingEngine {
  constructor(inner) {
    this.inner = inner;
    this.backend = inner.backend;
    this.interrupts = [];
  }

  discover() {
    return this.inner.discover();
  }

  start(spec, signal) {
    return this.inner.start(spec, signal);
  }

  resume(ref, spec, signal) {
    return this.inner.resume(ref, spec, signal);
  }

  events(ref, signal) {
    return this.inner.events(ref, signal);
  }

  async interrupt(ref) {
    this.interrupts.push(ref);
    return this.inner.interrupt(ref);
  }
}

const makeHarness = (tasks, runtimeId) => {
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
    newMessageId: () => uuid((messageCounter += 1)),
    newWorkerId: () => `w-${(workerCounter += 1)}`,
  });
  return { clock, scheduler, fakeEngine, engine, native, runtime };
};

const planFor = (task) => ({
  lane: selectWorkerLane(task),
  cwd: 'C:\\repo',
  allowedTools: task.role === 'executor' ? ['Read', 'Grep', 'Edit'] : ['Read', 'Grep'],
  timeoutMs: 600_000,
  promptRef: `prompts/${task.id}.md`,
});

const handleOf = (record, kind) => {
  if (record.handle?.kind !== kind) throw new Error(`expected a ${kind} handle`);
  return record.handle;
};

const lines = [];
const out = (key, value) => {
  lines.push(`${key}=${value}`);
};

// One read-only native Task lane and one sdk writer lane.
const lanes = makeHarness(
  [task('t-read', { role: 'explore' }), task('t-write', { writePaths: ['src'] })],
  'rt-lanes',
);
const read = await lanes.runtime.dispatch(planFor);
const write = await lanes.runtime.dispatch(planFor);
if (read === null || write === null) throw new Error('expected two claims');
await flush();

const ackMessages = lanes.runtime.mailbox
  .list()
  .filter((message) => message.type === 'ack')
  .map((message) => `${message.workerId}:${message.fencingToken}`)
  .sort();
const readRecord = lanes.runtime.record(read.workerId);
const writeRecord = lanes.runtime.record(write.workerId);
out('lanes', `${read.workerId}:${read.lane},${write.workerId}:${write.lane}`);
out('backends', `${readRecord.backend},${writeRecord.backend}`);
out('claimTokens', ackMessages.join(','));
out('startTokens', `${read.workerId}:${readRecord.lease.fencingToken},${write.workerId}:${writeRecord.lease.fencingToken}`);

lanes.native.finish(handleOf(read, 'native-task').task, 'pass', ['ev-read']);
lanes.fakeEngine.finish(handleOf(write, 'engine').session, 'pass');
const [readOutcome, writeOutcome] = await Promise.all([
  lanes.runtime.wait(read.workerId),
  lanes.runtime.wait(write.workerId),
]);
out('outcomes', `${readOutcome.status},${writeOutcome.status}`);
out('reportedTasks', lanes.scheduler.tasksInOrder().map((entry) => `${entry.id}:${entry.status}`).join(','));
const mailboxTypes = new Map();
for (const message of lanes.runtime.mailbox.list()) {
  if (message.workerId === undefined) continue;
  const types = mailboxTypes.get(message.workerId) ?? [];
  types.push(message.type);
  mailboxTypes.set(message.workerId, types);
}
out(
  'mailboxTypes',
  [...mailboxTypes.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([workerId, types]) => `${workerId}:${types.join('+')}`)
    .join(','),
);
out(
  'reports',
  lanes.runtime
    .records()
    .map((record) => `${record.workerId}:${record.report.status}/${record.report.evidenceIds.join('+')}`)
    .join(','),
);

const readFinal = lanes.runtime.record(read.workerId);
const writeFinal = lanes.runtime.record(write.workerId);
lanes.scheduler.complete('t-read', read.workerId, readFinal.lease.fencingToken, ['ev-read']);
lanes.scheduler.complete('t-write', write.workerId, writeFinal.lease.fencingToken);
out('completedTasks', lanes.scheduler.tasksInOrder().map((entry) => `${entry.id}:${entry.status}`).join(','));
out(
  'completedEvidence',
  lanes.scheduler.tasksInOrder().map((entry) => `${entry.id}:${entry.evidenceIds.join('+') || '-'}`).join(','),
);

const mailboxSnapshot = lanes.runtime.mailbox.exportState();
const restoredMailbox = Mailbox.restore(mailboxSnapshot, {
  runId: lanes.scheduler.runId,
  clock: lanes.clock,
});
out('mailboxSnapshot', `${mailboxSnapshot.messages.length}:${restoredMailbox.list().length}`);
for (const message of lanes.runtime.mailbox.pending('leader')) {
  lanes.runtime.mailbox.ack('leader', message.messageId);
}
out('mailboxPendingAfterAck', lanes.runtime.mailbox.pending('leader').length);

// Stale engine worker: reap, interrupt only its own session, then retry the task.
const stale = makeHarness([task('t-stale', { writePaths: ['src'] })], 'rt-stale');
const staleWorker = await stale.runtime.dispatch(planFor);
if (staleWorker === null) throw new Error('expected a stale worker');
await flush();
const staleToken = stale.runtime.record(staleWorker.workerId).lease.fencingToken;
stale.clock.advance(61_000);
out('staleReaped', (await stale.runtime.reap()).join(','));
out('staleWorkerStatus', stale.runtime.record(staleWorker.workerId).status);
out('staleTaskStatus', stale.scheduler.tasksInOrder()[0].status);
out('staleEngineInterrupts', stale.engine.interrupts.length);
stale.clock.advance(1_000);
const staleRetry = await stale.runtime.dispatch(planFor);
if (staleRetry === null) throw new Error('expected a retry');
const staleRetryToken = stale.runtime.record(staleRetry.workerId).lease.fencingToken;
out('staleRetryToken', `${staleToken}->${staleRetryToken}`);
stale.fakeEngine.finish(handleOf(staleRetry, 'engine').session, 'pass');
await stale.runtime.wait(staleRetry.workerId);
const staleRetryFinal = stale.runtime.record(staleRetry.workerId);
stale.scheduler.complete('t-stale', staleRetry.workerId, staleRetryFinal.lease.fencingToken);
out('staleRetryStatus', stale.scheduler.tasksInOrder()[0].status);

// Heartbeat renewal keeps a live lease; a foreign runtime cannot stop the worker.
const live = makeHarness([task('t-live', { writePaths: ['src'] })], 'rt-live');
const liveWorker = await live.runtime.dispatch(planFor);
if (liveWorker === null) throw new Error('expected a live worker');
await flush();
const beforeHeartbeat = live.runtime.record(liveWorker.workerId).lease.fencingToken;
live.clock.advance(30_000);
const renewed = live.runtime.heartbeat(liveWorker.workerId);
live.clock.advance(40_000);
out('heartbeatToken', `${beforeHeartbeat}->${renewed.lease.fencingToken}`);
out('heartbeatKeptLease', (await live.runtime.reap()).length === 0);
let foreignMessageCounter = 0;
const foreign = new WorkerRuntime({
  scheduler: live.scheduler,
  engine: live.engine,
  nativeTasks: live.native,
  clock: live.clock,
  runtimeId: 'rt-foreign',
  heartbeatIntervalMs: 10_000,
  newMessageId: () => uuid(1_000 + (foreignMessageCounter += 1)),
  newWorkerId: () => 'w-foreign',
});
let foreignStop = 'allowed';
try {
  await foreign.stop(liveWorker.workerId);
} catch (error) {
  foreignStop = error.code;
}
out('foreignStop', foreignStop);
out('foreignInterrupts', live.engine.interrupts.length);
out('ownedWorkerStatus', live.runtime.record(liveWorker.workerId).status);
live.fakeEngine.finish(handleOf(liveWorker, 'engine').session, 'pass');
out('liveOutcome', (await live.runtime.wait(liveWorker.workerId)).status);

// Stale native worker: the native bridge is stopped and no engine session is touched.
const nativeStale = makeHarness([task('t-native-stale', { role: 'explore' })], 'rt-native-stale');
const nativeWorker = await nativeStale.runtime.dispatch(planFor);
if (nativeWorker === null) throw new Error('expected a native worker');
await flush();
nativeStale.clock.advance(61_000);
out('nativeStaleReaped', (await nativeStale.runtime.reap()).join(','));
out('nativeStops', nativeStale.native.stoppedTaskIds.join(','));
out('nativeStaleEngineInterrupts', nativeStale.engine.interrupts.length);
out('nativeStaleTaskStatus', nativeStale.scheduler.tasksInOrder()[0].status);

// A read-only role can never declare writes, even on the engine lane.
const rejected = makeHarness([task('t-bad', { role: 'planner', writePaths: ['src'] })], 'rt-rejected');
let rejectedCode = 'allowed';
try {
  await rejected.runtime.dispatch((entry) => ({ ...planFor(entry), lane: 'engine' }));
} catch (error) {
  rejectedCode = error.code;
}
out('laneRejection', rejectedCode);
out('laneRejectionTaskStatus', rejected.scheduler.tasksInOrder()[0].status);
out('laneRejectionMailbox', rejected.runtime.mailbox.size);

// Stop reasons are sanitized before they reach the worker record or mailbox.
const stopped = makeHarness([task('t-stop', { role: 'explore' })], 'rt-stop');
const stopWorker = await stopped.runtime.dispatch(planFor);
if (stopWorker === null) throw new Error('expected a stoppable worker');
await flush();
const stopOutcome = await stopped.runtime.stop(stopWorker.workerId, 'operator\u0007stop');
out('stopOutcome', `${stopOutcome.status}:${stopOutcome.failure}`);
out('stopReason', stopped.runtime.record(stopWorker.workerId).failure.reason);
out('stopTaskStatus', stopped.scheduler.tasksInOrder()[0].status);

console.log(lines.join('\n'));
