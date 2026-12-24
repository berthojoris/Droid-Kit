import path from 'node:path';

import {
  IntegrationLeader,
  Scheduler,
  taskSchema,
  validationRecordSchema,
  validatorSpecSchema,
  worktreeRecordSchema,
} from '../../../packages/core/dist/index.js';
import {
  FakeGit,
  FakeIntegrationWorkspace,
  FakeValidator,
  ManualClock,
} from '../../../packages/core/dist/testing/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = '2024-05-01T10:00:00.000Z';
const OWNER = 'executor-1';
const TASK_ID = 'T033-integration';
const BASE = '1'.repeat(40);
const ROOT = path.resolve('/omd-t033-repo');
const WORKTREE_PATH = path.join(ROOT, '.omd', 'worktrees', 'w-worker0001');
const INTEGRATION_ROOT = path.join(ROOT, '.omd', 'integration');
const OPTIONS = {
  maxConcurrency: 2,
  leaseTtlMs: 60_000,
  backoff: { baseMs: 1_000, maxMs: 8_000 },
};
const SOURCE = { revision: 1, lastEventHash: 'c'.repeat(64) };
const VALIDATOR = validatorSpecSchema.parse({
  schemaVersion: 1,
  validatorId: 'v-aggregate',
  kind: 'command',
  argv: ['pnpm', 'test'],
  cwd: 'packages/core',
  timeoutMs: 60_000,
});

const out = (key, value) => {
  process.stdout.write(`${key}=${String(value)}\n`);
};

const makeTask = () =>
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

const makeRecord = (evidenceId, resultCommit) =>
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
    resultCommit,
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
  });

class Worktrees {
  constructor(record) {
    this.record = record;
  }

  load() {
    return Promise.resolve(this.record);
  }

  verifyScope(worktreeId, result) {
    return Promise.resolve({
      worktreeId,
      base: this.record.base,
      head: result ?? this.record.head,
      // Mirrors WorktreeManager: a committed result is not a clean checkout.
      clean: result === this.record.base,
      files: ['src/app.ts'],
    });
  }
}

class EvidenceReader {
  constructor(record) {
    this.records = new Map([[record.evidenceId, record]]);
  }

  readRecord(evidenceId, source) {
    const record = this.records.get(evidenceId);
    if (record === undefined) return Promise.reject(Object.assign(new Error(), { code: 'record-missing' }));
    if (
      source !== undefined &&
      (record.sourceRevision !== source.revision || record.sourceHash !== source.lastEventHash)
    ) {
      return Promise.reject(Object.assign(new Error(), { code: 'stale-source' }));
    }
    return Promise.resolve(record);
  }
}

const setup = async (validator) => {
  const clock = new ManualClock(AT);
  const scheduler = new Scheduler([makeTask()], OPTIONS, { clock, platform: 'win32' });
  const claimed = scheduler.claimNext(OWNER);
  const started = scheduler.start(TASK_ID, OWNER, claimed.lease.fencingToken);
  scheduler.report(TASK_ID, OWNER, started.lease.fencingToken, ['ev-worker']);
  const token = scheduler.tasksInOrder()[0].lease.fencingToken;

  const git = new FakeGit({ root: ROOT, commonDir: path.join(ROOT, '.git'), head: BASE });
  await git.createWorktree({ path: WORKTREE_PATH, branch: 'omd/w-worker0001', base: BASE });
  const commit = await git.commit({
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
    head: commit.commit,
    writePaths: ['src'],
    status: 'ready',
    createdAt: AT,
    updatedAt: AT,
  });
  const evidence = new EvidenceReader(makeRecord('ev-worker', commit.commit));
  const leader = new IntegrationLeader({
    scheduler,
    git,
    worktrees: new Worktrees(record),
    workspaces: new FakeIntegrationWorkspace(git),
    evidence,
    validator,
    integrationRoot: INTEGRATION_ROOT,
    clock,
  });
  const request = (overrides = {}) => ({
    taskId: TASK_ID,
    owner: OWNER,
    fencingToken: token,
    worktreeId: 'w-worker0001',
    resultCommit: commit.commit,
    planRevision: 0,
    evidenceIds: ['ev-worker'],
    source: SOURCE,
    validator: VALIDATOR,
    ...overrides,
  });
  return { scheduler, git, leader, request, commit: commit.commit };
};

const happyValidator = new FakeValidator();
const happy = await setup(happyValidator);
const workerStatusBefore = happy.scheduler.tasksInOrder()[0].status;
const happyResult = await happy.leader.integrate(happy.request());
out('workerStatusBefore', workerStatusBefore);
out('integrationHeadChanged', happyResult.integrationCommit !== BASE);
out('integrationPath', happyResult.integrationPath.replaceAll('\\', '/'));
out('aggregateStatus', happyResult.aggregate.status);
out(
  'aggregateWorktree',
  happyValidator.calls[0]?.context.worktreePath.replaceAll('\\', '/'),
);
out('validatorCalls', happyValidator.calls.length);
out(
  'aggregateResultCommitBound',
  happyValidator.calls[0]?.context.resultCommit === happyResult.integrationCommit,
);
out('taskAfter', happyResult.completedTask.status);
await happy.leader.close(true);

const dirtyValidator = new FakeValidator();
const dirty = await setup(dirtyValidator);
dirty.git.markDirty(WORKTREE_PATH, ['src/app.ts']);
try {
  await dirty.leader.integrate(dirty.request());
  out('dirtyWorker', 'unexpected-success');
} catch (error) {
  out('dirtyWorker', error.code);
}
out('dirtyWorkerValidatorCalls', dirtyValidator.calls.length);
out('dirtyWorkerTaskStatus', dirty.scheduler.tasksInOrder()[0].status);
await dirty.leader.close(true);

const conflictValidator = new FakeValidator();
const conflict = await setup(conflictValidator);
conflict.git.markCherryPickConflict(conflict.commit);
try {
  await conflict.leader.integrate(conflict.request());
  out('conflict', 'unexpected-success');
} catch (error) {
  out('conflict', error.code);
}
out('conflictTaskStatus', conflict.scheduler.tasksInOrder()[0].status);
out('conflictValidatorCalls', conflictValidator.calls.length);
await conflict.leader.close(true);

const failing = await setup(new FakeValidator({ outcome: { status: 'fail', exitCode: 1 } }));
try {
  await failing.leader.integrate(failing.request());
  out('validatorFailure', 'unexpected-success');
} catch (error) {
  out('validatorFailure', error.code);
}
out('validatorFailureTaskStatus', failing.scheduler.tasksInOrder()[0].status);
const integrationPath = path.join(INTEGRATION_ROOT, `run-${RUN_ID}`);
out('validatorFailureHeadReset', (await failing.git.status(integrationPath)).head === BASE);
await failing.leader.close(true);

const broken = await setup(new FakeValidator({ outcome: { status: 'fail', exitCode: 1 } }));
broken.git.failNextReset();
try {
  await broken.leader.integrate(broken.request());
} catch (error) {
  out('rollbackFailure', error.code);
}
try {
  await broken.leader.integrate(broken.request());
} catch (error) {
  out('afterRollbackFailure', error.code);
}
out('rollbackTaskStatus', broken.scheduler.tasksInOrder()[0].status);
