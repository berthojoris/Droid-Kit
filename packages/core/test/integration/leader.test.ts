import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  FakeGit,
  FakeIntegrationWorkspace,
  FakeValidator,
  ManualClock,
} from '../../src/testing/index.js';
import {
  IntegrationLeader,
  Scheduler,
  WorktreeError,
  evidenceSchema,
  evidenceSourceSchema,
  taskSchema,
  validationRecordSchema,
  validatorSpecSchema,
  worktreeRecordSchema,
  type Evidence,
  type EvidenceSource,
  type IntegrationEvidenceReader,
  type IntegrationRequest,
  type IntegrationWorktrees,
  type RecordEvidenceInput,
  type Task,
  type ValidationRecord,
  type ValidatorPort,
  type WorktreeRecord,
  type WorktreeScope,
} from '../../src/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = '2024-05-01T10:00:00.000Z';
const OWNER = 'executor-1';
const TASK_ID = 'T033-integration';
const BASE = '1'.repeat(40);
const ROOT = 'C:\\repo';
const WORKTREE_PATH = 'C:\\repo\\.omd\\worktrees\\w-worker0001';
const INTEGRATION_ROOT = 'C:\\repo\\.omd\\integration';
const INTEGRATION_PATH = path.join(INTEGRATION_ROOT, `run-${RUN_ID}`);
const SOURCE: EvidenceSource = evidenceSourceSchema.parse({
  revision: 1,
  lastEventHash: 'c'.repeat(64),
});
const VALIDATOR = validatorSpecSchema.parse({
  schemaVersion: 1,
  validatorId: 'v-aggregate',
  kind: 'command',
  argv: ['pnpm', 'exec', 'vitest', 'run'],
  cwd: 'packages/core',
  timeoutMs: 60_000,
});
const OPTIONS = {
  maxConcurrency: 2,
  leaseTtlMs: 60_000,
  backoff: { baseMs: 1_000, maxMs: 8_000 },
} as const;

class CodedError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const makeTask = (): Task =>
  taskSchema.parse({
    schemaVersion: 1,
    id: TASK_ID,
    runId: RUN_ID,
    title: 'Integrate the worker result',
    description: 'Verify and integrate one task',
    role: 'executor',
    status: 'pending',
    dependencies: [],
    writePaths: ['src'],
    acceptanceCriteria: [],
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    createdAt: AT,
    updatedAt: AT,
    evidenceIds: [],
  });

const makeRecord = (
  evidenceId: string,
  resultCommit: string | undefined,
  overrides: Partial<ValidationRecord> = {},
): ValidationRecord =>
  validationRecordSchema.parse({
    schemaVersion: 1,
    recordId: `evr-${evidenceId}`,
    evidenceId,
    runId: RUN_ID,
    taskId: TASK_ID,
    planRevision: 0,
    sourceRevision: SOURCE.revision,
    sourceHash: SOURCE.lastEventHash,
    repoBase: BASE,
    ...(resultCommit === undefined ? {} : { resultCommit }),
    status: 'pass',
    artifacts: [],
    argv: ['pnpm', 'test'],
    cwd: 'packages/core',
    startedAt: AT,
    endedAt: AT,
    validatedAt: AT,
    exitCode: 0,
    validator: { identity: 'worker-validator' },
    recordSha256: 'b'.repeat(64),
    ...overrides,
  });

class FakeEvidenceReader implements IntegrationEvidenceReader {
  readonly records = new Map<string, ValidationRecord>();
  readonly recorded: ValidationRecord[] = [];

  add(record: ValidationRecord): void {
    this.records.set(record.evidenceId, record);
  }

  recordEvidence(input: RecordEvidenceInput): Promise<ValidationRecord> {
    const evidence: Evidence = evidenceSchema.parse(input.evidence);
    const record = validationRecordSchema.parse({
      schemaVersion: 1,
      recordId: `evr-${evidence.evidenceId}`,
      evidenceId: evidence.evidenceId,
      runId: evidence.runId,
      ...(evidence.taskId === undefined ? {} : { taskId: evidence.taskId }),
      planRevision: evidence.planRevision,
      sourceRevision: input.source.revision,
      sourceHash: input.source.lastEventHash,
      repoBase: evidence.repoBase,
      ...(evidence.resultCommit === undefined ? {} : { resultCommit: evidence.resultCommit }),
      status: evidence.status,
      artifacts: [],
      argv: evidence.argv,
      cwd: evidence.cwd,
      startedAt: evidence.startedAt,
      endedAt: evidence.endedAt,
      validatedAt: AT,
      ...(evidence.exitCode === undefined ? {} : { exitCode: evidence.exitCode }),
      validator: input.validator,
      recordSha256: 'e'.repeat(64),
    });
    this.records.set(record.evidenceId, record);
    this.recorded.push(record);
    return Promise.resolve(record);
  }

  readRecord(evidenceId: string, source?: EvidenceSource): Promise<ValidationRecord> {
    const record = this.records.get(evidenceId);
    if (record === undefined) return Promise.reject(new CodedError('record-missing'));
    if (
      source !== undefined &&
      (record.sourceRevision !== source.revision || record.sourceHash !== source.lastEventHash)
    ) {
      return Promise.reject(new CodedError('stale-source'));
    }
    return Promise.resolve(record);
  }
}

class FakeWorktrees implements IntegrationWorktrees {
  readonly record: WorktreeRecord;
  loadError: Error | undefined;
  scopeError: Error | undefined;

  constructor(record: WorktreeRecord) {
    this.record = record;
  }

  load(): Promise<WorktreeRecord> {
    if (this.loadError !== undefined) return Promise.reject(this.loadError);
    return Promise.resolve(this.record);
  }

  verifyScope(worktreeId: string, result?: string): Promise<WorktreeScope> {
    if (this.scopeError !== undefined) return Promise.reject(this.scopeError);
    return Promise.resolve({
      worktreeId,
      base: this.record.base,
      head: result ?? this.record.head,
      // A committed result is not a clean checkout; the leader must not treat the two as equal.
      clean: result === this.record.base,
      files: ['src/app.ts'],
    });
  }
}

interface Harness {
  readonly clock: ManualClock;
  readonly scheduler: Scheduler;
  readonly git: FakeGit;
  readonly worktrees: FakeWorktrees;
  readonly evidence: FakeEvidenceReader;
  readonly validator: ValidatorPort;
  readonly leader: IntegrationLeader;
  readonly token: number;
  readonly commit: string;
  readonly request: (overrides?: Partial<IntegrationRequest>) => IntegrationRequest;
}

const fakeValidator = (validator: ValidatorPort): FakeValidator => {
  if (!(validator instanceof FakeValidator)) throw new Error('expected a FakeValidator');
  return validator;
};

const setup = async (validator?: ValidatorPort, clock = new ManualClock(AT)): Promise<Harness> => {
  const scheduler = new Scheduler([makeTask()], OPTIONS, { clock, platform: 'linux' });
  const claimed = scheduler.claimNext(OWNER);
  if (claimed === null) throw new Error('task was not claimed');
  const started = scheduler.start(TASK_ID, OWNER, claimed.lease.fencingToken);
  const startedToken = started.lease?.fencingToken;
  if (startedToken === undefined) throw new Error('started task has no lease');
  scheduler.report(TASK_ID, OWNER, startedToken, ['ev-worker']);
  const reported = scheduler.tasksInOrder().find((task) => task.id === TASK_ID);
  const token = reported?.lease?.fencingToken;
  if (token === undefined) throw new Error('reported task has no lease');

  const git = new FakeGit({ root: ROOT, commonDir: path.join(ROOT, '.git'), head: BASE });
  await git.createWorktree({
    path: WORKTREE_PATH,
    branch: 'omd/w-worker0001',
    base: BASE,
  });
  const committed = await git.commit({
    worktree: WORKTREE_PATH,
    message: 'feat: worker result',
    paths: ['src/app.ts'],
    expectedHead: BASE,
  });
  const record = worktreeRecordSchema.parse({
    schemaVersion: 1,
    worktreeId: 'w-worker0001',
    runId: RUN_ID,
    taskId: TASK_ID,
    repositoryRoot: ROOT,
    commonDir: path.join(ROOT, '.git'),
    path: WORKTREE_PATH,
    branch: 'omd/w-worker0001',
    base: BASE,
    head: committed.commit,
    writePaths: ['src'],
    status: 'ready',
    createdAt: AT,
    updatedAt: AT,
  });
  const worktrees = new FakeWorktrees(record);
  const evidence = new FakeEvidenceReader();
  evidence.add(makeRecord('ev-worker', committed.commit));
  const effectiveValidator = validator ?? new FakeValidator({ clock });
  const leader = new IntegrationLeader({
    scheduler,
    git,
    worktrees,
    workspaces: new FakeIntegrationWorkspace(git),
    evidence,
    validator: effectiveValidator,
    integrationRoot: INTEGRATION_ROOT,
    clock,
  });

  return {
    clock,
    scheduler,
    git,
    worktrees,
    evidence,
    validator: effectiveValidator,
    leader,
    token,
    commit: committed.commit,
    request: (overrides = {}): IntegrationRequest => ({
      taskId: TASK_ID,
      owner: OWNER,
      fencingToken: token,
      worktreeId: 'w-worker0001',
      resultCommit: committed.commit,
      planRevision: 0,
      evidenceIds: ['ev-worker'],
      source: SOURCE,
      validator: VALIDATOR,
      ...overrides,
    }),
  };
};

describe('IntegrationLeader', () => {
  it('integrates a reported worker commit and completes the task', async () => {
    const harness = await setup();
    const result = await harness.leader.integrate(harness.request());

    expect(result.completedTask.status).toBe('completed');
    expect(result.integrationPath).toBe(INTEGRATION_PATH);
    expect(result.integrationCommit).not.toBe(BASE);
    expect(harness.scheduler.tasksInOrder()[0]?.status).toBe('completed');
    const status = await harness.git.status(INTEGRATION_PATH);
    expect(status).toMatchObject({ head: result.integrationCommit, clean: true });
    const validator = fakeValidator(harness.validator);
    expect(validator.calls).toHaveLength(1);
    expect(validator.calls[0]?.context.worktreePath).toBe(INTEGRATION_PATH);
    expect(validator.calls[0]?.context.repoBase).toBe(BASE);
    expect(validator.calls[0]?.context.resultCommit).toBe(result.integrationCommit);
    expect(result.aggregateEvidenceId).toBe('ev-0001');
    expect(harness.evidence.recorded).toHaveLength(1);
    expect(harness.evidence.recorded[0]?.validator.identity).toBe('integration-validator');
    expect(result.completedTask.evidenceIds).toContain('ev-0001');
    await harness.leader.close(true);
  });

  it('blocks a conflict without completing the task or running the aggregate gate', async () => {
    const harness = await setup();
    harness.git.markCherryPickConflict(harness.commit);

    await expect(harness.leader.integrate(harness.request())).rejects.toMatchObject({
      code: 'integration-conflict',
    });
    expect(harness.scheduler.tasksInOrder()[0]?.status).toBe('reported');
    expect(fakeValidator(harness.validator).calls).toHaveLength(0);
    await harness.leader.close(true);
  });

  it('rolls back a failing aggregate validator and keeps the task reported', async () => {
    const harness = await setup(new FakeValidator({ outcome: { status: 'fail', exitCode: 1 } }));

    await expect(harness.leader.integrate(harness.request())).rejects.toMatchObject({
      code: 'validator-failed',
    });
    expect(harness.scheduler.tasksInOrder()[0]?.status).toBe('reported');
    expect((await harness.git.status(INTEGRATION_PATH)).head).toBe(BASE);
  });

  it('blocks on a lease that is no longer held by the caller', async () => {
    const harness = await setup();
    const request = harness.request({ fencingToken: harness.token + 1 });

    await expect(harness.leader.integrate(request)).rejects.toMatchObject({
      code: 'lease-lost',
    });
    expect(harness.scheduler.tasksInOrder()[0]?.status).toBe('reported');
    expect(fakeValidator(harness.validator).calls).toHaveLength(0);
  });

  it('rejects a scoped worktree that fails verification', async () => {
    const harness = await setup();
    harness.worktrees.scopeError = new WorktreeError('scope-violation', 'outside scope');

    await expect(harness.leader.integrate(harness.request())).rejects.toMatchObject({
      code: 'scope-violation',
    });
    expect(harness.scheduler.tasksInOrder()[0]?.status).toBe('reported');
  });

  it('rejects uncommitted files in the worker checkout before touching Git', async () => {
    const harness = await setup();
    harness.git.markDirty(WORKTREE_PATH, ['src/app.ts']);

    await expect(harness.leader.integrate(harness.request())).rejects.toMatchObject({
      code: 'scope-violation',
    });
    expect(harness.scheduler.tasksInOrder()[0]?.status).toBe('reported');
    expect(fakeValidator(harness.validator).calls).toHaveLength(0);
  });

  it('rejects stale or unsatisfied evidence before touching Git', async () => {
    const stale = await setup();
    stale.evidence.records.set(
      'ev-worker',
      makeRecord('ev-worker', stale.commit, { sourceHash: 'd'.repeat(64) }),
    );
    await expect(stale.leader.integrate(stale.request())).rejects.toMatchObject({
      code: 'evidence-stale',
    });

    const missing = await setup();
    missing.evidence.records.clear();
    await expect(missing.leader.integrate(missing.request())).rejects.toMatchObject({
      code: 'evidence-missing',
    });

    const unbound = await setup();
    unbound.evidence.records.set('ev-worker', makeRecord('ev-worker', '2'.repeat(40)));
    await expect(unbound.leader.integrate(unbound.request())).rejects.toMatchObject({
      code: 'evidence-unsatisfied',
    });
    expect((await unbound.git.status(INTEGRATION_PATH)).head).toBe(BASE);
  });

  it('rolls back if the lease expires during the aggregate gate', async () => {
    const clock = new ManualClock(AT);
    const validator = new FakeValidator({ clock });
    const expiring: ValidatorPort = {
      evaluate: (spec, context, signal) => {
        clock.set('2024-05-01T10:02:00.000Z');
        return validator.evaluate(spec, context, signal);
      },
    };
    const harness = await setup(expiring, clock);

    await expect(harness.leader.integrate(harness.request())).rejects.toMatchObject({
      code: 'lease-lost',
    });
    expect(harness.scheduler.tasksInOrder()[0]?.status).not.toBe('completed');
    expect((await harness.git.status(INTEGRATION_PATH)).head).toBe(BASE);
  });

  it('blocks the leader after a failed rollback and never retries the patch', async () => {
    const harness = await setup(new FakeValidator({ outcome: { status: 'fail', exitCode: 1 } }));
    harness.git.failNextReset();

    await expect(harness.leader.integrate(harness.request())).rejects.toMatchObject({
      code: 'rollback-failed',
    });
    await expect(harness.leader.integrate(harness.request())).rejects.toMatchObject({
      code: 'integration-broken',
    });
    expect(harness.scheduler.tasksInOrder()[0]?.status).toBe('reported');
  });

  it('serializes concurrent integration attempts and completes only once', async () => {
    const harness = await setup();
    const [first, second] = await Promise.allSettled([
      harness.leader.integrate(harness.request()),
      harness.leader.integrate(harness.request()),
    ]);

    expect(first.status).toBe('fulfilled');
    expect(second.status).toBe('rejected');
    if (second.status === 'rejected') {
      expect(second.reason).toMatchObject({ code: 'task-not-reported' });
    }
    expect(harness.scheduler.tasksInOrder()[0]?.status).toBe('completed');
    await expect(harness.git.status(INTEGRATION_PATH)).resolves.toMatchObject({ clean: true });
  });

  it('rejects an already closed leader and an aborted request', async () => {
    const harness = await setup();
    const controller = new AbortController();
    controller.abort();
    await expect(
      harness.leader.integrate(harness.request(), controller.signal),
    ).rejects.toMatchObject({ code: 'aborted' });
    await harness.leader.close(true);
    await expect(harness.leader.integrate(harness.request())).rejects.toMatchObject({
      code: 'closed',
    });
  });
});
