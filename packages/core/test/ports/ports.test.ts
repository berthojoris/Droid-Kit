import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  agentSpecSchema,
  evidenceSchema,
  workflowEventSchema,
  type AgentSpec,
  type Evidence,
  type WorkflowEvent,
} from '../../src/domain/index.js';
import {
  PortError,
  capabilityReportSchema,
  engineEventSchema,
  gitCommitSchema,
  gitDiffSchema,
  notificationEventSchema,
  runContextSchema,
  stateAppendRequestSchema,
  validatorSpecSchema,
  type EngineEvent,
  type RunContext,
  type ValidatorSpec,
} from '../../src/ports/index.js';
import {
  FakeEngine,
  FakeGit,
  FakeNotifier,
  FakeState,
  FakeValidator,
  ManualClock,
} from '../../src/testing/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const AT = '2024-05-01T10:00:00.000Z';
const CWD = path.resolve('.');
const REPO_BASE = 'a'.repeat(40);
const EVENT_ID = '00000000-0000-4000-8000-000000000001';
const EVENT_ID_2 = '00000000-0000-4000-8000-000000000002';

const spec = (): AgentSpec =>
  agentSpecSchema.parse({
    role: 'executor',
    cwd: CWD,
    allowedTools: ['Read', 'Edit'],
    timeoutMs: 60_000,
    taskId: 'T014-ports',
    promptRef: 'prompts/T014.md',
  });

const runCreated = (): WorkflowEvent =>
  workflowEventSchema.parse({
    schemaVersion: 1,
    eventId: EVENT_ID,
    runId: RUN_ID,
    revision: 1,
    at: AT,
    actor: 'system',
    type: 'run.created',
    payload: {
      projectRoot: CWD,
      gitCommonDir: path.join(CWD, '.git'),
      worktreePath: CWD,
      stateRoot: path.join(CWD, '.omd'),
    },
  });

const validatorSpec = (): ValidatorSpec =>
  validatorSpecSchema.parse({
    schemaVersion: 1,
    validatorId: 'val-1',
    kind: 'command',
    argv: ['pnpm', 'test'],
    cwd: 'packages/core',
    timeoutMs: 60_000,
    expectedExitCodes: [0],
  });

const runContext = (): RunContext =>
  runContextSchema.parse({
    schemaVersion: 1,
    runId: RUN_ID,
    projectRoot: CWD,
    worktreePath: CWD,
    planRevision: 3,
    repoBase: REPO_BASE,
    taskId: 'T014-ports',
  });

const messageEvent = (): EngineEvent =>
  engineEventSchema.parse({
    schemaVersion: 1,
    eventId: EVENT_ID_2,
    at: AT,
    type: 'message',
    role: 'assistant',
    text: 'normalized output',
  });

describe('port schemas', () => {
  it('reject overlapping capability reports and malformed events', () => {
    expect(() =>
      capabilityReportSchema.parse({
        schemaVersion: 1,
        backend: 'sdk',
        supported: ['session', 'stream'],
        unsupported: ['stream'],
        checkedAt: AT,
      }),
    ).toThrow();
    expect(() =>
      engineEventSchema.parse({
        schemaVersion: 1,
        eventId: EVENT_ID,
        at: AT,
        type: 'tool',
        phase: 'started',
        name: 'Read',
      }),
    ).not.toThrow();
    expect(() =>
      engineEventSchema.parse({
        schemaVersion: 1,
        eventId: EVENT_ID,
        at: AT,
        type: 'session',
        status: 'invented',
      }),
    ).toThrow();
  });

  it('reject unsafe validator argv and stale state requests', () => {
    expect(() =>
      validatorSpecSchema.parse({ ...validatorSpec(), argv: ['pnpm', 'test\nrm -rf /'] }),
    ).toThrow();
    expect(() => stateAppendRequestSchema.parse({ runId: RUN_ID, expectedRevision: -1 })).toThrow();
  });
});

describe('FakeEngine', () => {
  it('streams deterministic normalized events and a terminal result', async () => {
    const clock = new ManualClock(AT);
    const engine = new FakeEngine({ clock });
    const ref = await engine.start(spec(), new AbortController().signal);
    const events: EngineEvent[] = [];
    const iterator = engine.events(ref, new AbortController().signal);
    engine.enqueue(ref, messageEvent());
    engine.finish(ref, 'pass');

    for await (const event of iterator) events.push(event);

    expect(events.map((event) => event.type)).toEqual(['session', 'message', 'result', 'session']);
    expect(events[0]).toMatchObject({ status: 'started' });
    expect(events[2]).toMatchObject({ status: 'pass' });
    expect(events[3]).toMatchObject({ status: 'completed' });
    expect((await engine.discover()).supported).toContain('interrupt');
  });

  it('honours interruption and cancellation', async () => {
    const engine = new FakeEngine({ clock: new ManualClock(AT) });
    const ref = await engine.start(spec(), new AbortController().signal);
    await engine.interrupt(ref);

    const events: EngineEvent[] = [];
    for await (const event of engine.events(ref, new AbortController().signal)) events.push(event);
    expect(events.map((event) => event.type)).toEqual(['session', 'session']);
    expect(events[1]).toMatchObject({ status: 'cancelled' });

    const aborted = new AbortController();
    aborted.abort();
    await expect(engine.start(spec(), aborted.signal)).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('FakeState', () => {
  it('enforces expected revision and run identity', async () => {
    const state = new FakeState();
    await expect(state.append(RUN_ID, 0, runCreated())).resolves.toBe(1);
    const view = await state.read(RUN_ID);
    expect(view.run).toMatchObject({ id: RUN_ID, status: 'created' });
    expect(view.revision).toBe(1);

    await expect(state.append(RUN_ID, 0, runCreated())).rejects.toBeInstanceOf(PortError);
    await expect(
      state.append(RUN_ID, 1, { ...runCreated(), runId: '00000000-0000-4000-8000-000000000099' }),
    ).rejects.toMatchObject({ code: 'state-conflict' });
    await expect(state.read('00000000-0000-4000-8000-000000000099')).rejects.toMatchObject({
      code: 'state-conflict',
    });
  });
});

describe('FakeValidator', () => {
  it('uses the injected clock and returns schema-valid evidence', async () => {
    const validator = new FakeValidator({ clock: new ManualClock(AT) });
    const evidence: Evidence = await validator.evaluate(
      validatorSpec(),
      runContext(),
      new AbortController().signal,
    );

    expect(evidenceSchema.parse(evidence)).toEqual(evidence);
    expect(evidence).toMatchObject({
      runId: RUN_ID,
      taskId: 'T014-ports',
      argv: ['pnpm', 'test'],
      cwd: 'packages/core',
      startedAt: AT,
      endedAt: AT,
      exitCode: 0,
      status: 'pass',
    });
    expect(validator.calls).toHaveLength(1);

    const aborted = new AbortController();
    aborted.abort();
    await expect(
      validator.evaluate(validatorSpec(), runContext(), aborted.signal),
    ).rejects.toMatchObject({ code: 'aborted' });
  });
});

describe('FakeGit', () => {
  it('models worktrees, commits, diffs and expected-head conflicts', async () => {
    const git = new FakeGit({
      root: CWD,
      commonDir: path.join(CWD, '.git'),
      head: REPO_BASE,
    });
    const worktreePath = path.join(CWD, '.omd-fake-worktree');
    const worktree = await git.createWorktree({
      path: worktreePath,
      branch: 'omd/T014-ports',
      base: REPO_BASE,
    });
    expect(worktree.head).toBe(REPO_BASE);
    expect((await git.discover(CWD)).head).toBe(REPO_BASE);
    expect(await git.status(worktreePath)).toMatchObject({ clean: true, files: [] });

    const commit = await git.commit({
      worktree: worktreePath,
      message: 'test: fake commit',
      paths: ['README.md'],
      expectedHead: REPO_BASE,
    });
    expect(gitCommitSchema.parse(commit).filesChanged).toBe(1);
    const diff = await git.diff({
      worktree: worktreePath,
      base: REPO_BASE,
      result: commit.commit,
    });
    expect(gitDiffSchema.parse(diff).sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(diff.files).toEqual(['README.md']);

    await expect(
      git.commit({
        worktree: worktreePath,
        message: 'stale',
        paths: [],
        expectedHead: REPO_BASE,
      }),
    ).rejects.toMatchObject({ code: 'git-conflict' });
    git.markDirty(worktreePath);
    await expect(git.removeWorktree(worktreePath, false)).rejects.toMatchObject({
      code: 'git-conflict',
    });
    await git.removeWorktree(worktreePath, true);
  });

  it('cherry-picks a commit, resets the owned checkout and reports conflicts', async () => {
    const git = new FakeGit({
      root: CWD,
      commonDir: path.join(CWD, '.git'),
      head: REPO_BASE,
    });
    const workerPath = path.join(CWD, '.omd-fake-worker');
    const integrationPath = path.join(CWD, '.omd-fake-integration');
    await git.createWorktree({ path: workerPath, branch: 'omd/T033-worker', base: REPO_BASE });
    await git.createWorktree({
      path: integrationPath,
      branch: 'omd/T033-integration',
      base: REPO_BASE,
    });
    const commit = await git.commit({
      worktree: workerPath,
      message: 'feat: worker',
      paths: ['src/app.ts'],
      expectedHead: REPO_BASE,
    });

    const picked = await git.cherryPick({
      worktree: integrationPath,
      commit: commit.commit,
      expectedHead: REPO_BASE,
    });
    expect(picked).toMatchObject({ parent: REPO_BASE, filesChanged: 1 });
    const restored = await git.reset({
      worktree: integrationPath,
      commit: REPO_BASE,
      expectedHead: picked.commit,
    });
    expect(restored).toMatchObject({ head: REPO_BASE, clean: true });

    git.markCherryPickConflict(commit.commit);
    await expect(
      git.cherryPick({
        worktree: integrationPath,
        commit: commit.commit,
        expectedHead: REPO_BASE,
      }),
    ).rejects.toMatchObject({ code: 'git-conflict' });
    expect((await git.status(integrationPath)).head).toBe(REPO_BASE);
  });

  it('rejects a working directory outside the repository', async () => {
    const git = new FakeGit({ root: CWD, commonDir: path.join(CWD, '.git'), head: REPO_BASE });
    await expect(git.discover(path.dirname(CWD))).rejects.toMatchObject({ code: 'invalid-input' });
  });
});

describe('FakeNotifier', () => {
  it('is disabled by default and records only enabled deliveries', async () => {
    const event = notificationEventSchema.parse({
      schemaVersion: 1,
      notificationId: 'ntf-1',
      runId: RUN_ID,
      kind: 'run.completed',
      createdAt: AT,
      title: 'Run complete',
      body: 'bounded redacted text',
    });
    const disabled = new FakeNotifier({ clock: new ManualClock(AT) });
    await expect(disabled.send(event)).resolves.toMatchObject({ delivered: false });

    const enabled = new FakeNotifier({ enabled: true, clock: new ManualClock(AT) });
    await expect(enabled.send(event)).resolves.toMatchObject({ delivered: true });
    expect(enabled.sent).toEqual([event]);
    expect(disabled.sent).toEqual([]);
  });
});
