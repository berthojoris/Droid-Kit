import { describe, expect, it } from 'vitest';

import {
  PortError,
  SlopCleanup,
  SlopError,
  evidenceSchema,
  slopResultSchema,
  type Evidence,
  type RunContext,
  type SlopApplyInput,
  type SlopPlanItem,
  type SlopPlannerInput,
  type SlopPlannerPort,
  type SlopSnapshot,
  type SlopWorkspacePort,
  type ValidatorPort,
  type ValidatorSpec,
} from '../../src/index.js';
import { ManualClock } from '../../src/testing/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const BASE = 'a'.repeat(40);
const AT = '2024-05-01T10:00:00.000Z';
const SCOPE = ['src/a.ts', 'src/b.ts'] as const;
const CONTEXT: RunContext = {
  schemaVersion: 1,
  runId: RUN_ID,
  projectRoot: 'C:\\repo',
  worktreePath: 'C:\\repo',
  planRevision: 1,
  repoBase: BASE,
};
const SPEC: ValidatorSpec = {
  schemaVersion: 1,
  validatorId: 'val-tests',
  kind: 'command',
  argv: ['node', 'test'],
  cwd: '.',
  timeoutMs: 60_000,
};

const snapshot = (sha: string, files: readonly string[] = SCOPE): SlopSnapshot => ({
  base: BASE,
  diffSha256: sha.repeat(64),
  filesChanged: files.length,
  files: [...files],
});

const BASELINE = snapshot('b');
const CLEANED = snapshot('c');
const OUTSIDE = snapshot('e', ['src/outside.ts']);
const SAME_SHA_OTHER_FILES: SlopSnapshot = {
  ...BASELINE,
  files: ['src/b.ts', 'src/a.ts'],
};
const OTHER_BASE: SlopSnapshot = {
  ...CLEANED,
  base: 'f'.repeat(40),
};

const item = (id: string, path = 'src/a.ts'): SlopPlanItem => ({
  id: `slop-${id}`,
  smell: 'duplication',
  path,
  summary: 'Remove the duplicate branch.',
  action: 'deduplicate',
});

const request = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  context: CONTEXT,
  scope: [...SCOPE],
  validators: [SPEC],
  ...overrides,
});

class FakeWorkspace implements SlopWorkspacePort {
  current: SlopSnapshot;
  readonly snapshots: SlopSnapshot[] = [];
  readonly rollbackCalls: number[] = [];
  rollbackError: Error | undefined;
  snapshotError: Error | undefined;
  snapshotErrorAfter = 0;

  constructor(private readonly baseline: SlopSnapshot) {
    this.current = baseline;
  }

  snapshot(signal: AbortSignal): Promise<unknown> {
    if (signal.aborted) return Promise.reject(new PortError('aborted', 'cancelled'));
    if (this.snapshotError !== undefined && this.snapshots.length >= this.snapshotErrorAfter) {
      return Promise.reject(this.snapshotError);
    }
    this.snapshots.push(this.current);
    return Promise.resolve(this.current);
  }

  rollback(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new PortError('aborted', 'cancelled'));
    this.rollbackCalls.push(this.rollbackCalls.length + 1);
    if (this.rollbackError !== undefined) return Promise.reject(this.rollbackError);
    this.current = this.baseline;
    return Promise.resolve();
  }
}

class FakePlanner implements SlopPlannerPort {
  readonly calls: SlopPlannerInput[] = [];

  constructor(private readonly handler: (input: SlopPlannerInput) => unknown) {}

  plan(input: SlopPlannerInput): Promise<unknown> {
    this.calls.push(input);
    return Promise.resolve().then(() => this.handler(input));
  }
}

class FakeExecutor {
  readonly calls: SlopApplyInput[] = [];

  constructor(private readonly handler: (input: SlopApplyInput) => unknown) {}

  apply(input: SlopApplyInput): Promise<unknown> {
    this.calls.push(input);
    return Promise.resolve().then(() => this.handler(input));
  }
}

class FakeValidator implements ValidatorPort {
  readonly calls: { spec: ValidatorSpec; context: RunContext }[] = [];
  readonly failCalls: Set<number>;
  readonly failedTests: Set<number>;
  readonly skippedOnly: Set<number>;
  readonly errors: Set<number>;
  private readonly wrongRun: boolean;
  private readonly duplicateEvidence: boolean;
  private readonly wrongDiff: Set<number>;
  private readonly onCall: ((call: number) => void) | undefined;
  private sequence = 0;

  constructor(
    options: {
      readonly failCalls?: readonly number[];
      readonly failedTests?: readonly number[];
      readonly skippedOnly?: readonly number[];
      readonly errors?: readonly number[];
      readonly wrongRun?: boolean;
      readonly duplicateEvidence?: boolean;
      readonly wrongDiffCalls?: readonly number[];
      readonly onCall?: (call: number) => void;
    } = {},
  ) {
    this.failCalls = new Set(options.failCalls ?? []);
    this.failedTests = new Set(options.failedTests ?? []);
    this.skippedOnly = new Set(options.skippedOnly ?? []);
    this.errors = new Set(options.errors ?? []);
    this.wrongRun = options.wrongRun === true;
    this.duplicateEvidence = options.duplicateEvidence === true;
    this.wrongDiff = new Set(options.wrongDiffCalls ?? []);
    this.onCall = options.onCall;
  }

  evaluate(
    spec: ValidatorSpec,
    context: RunContext,
    signal: AbortSignal,
    expectedDiffSha?: string,
  ): Promise<Evidence> {
    this.calls.push({ spec, context });
    if (signal.aborted) return Promise.reject(new PortError('aborted', 'cancelled'));
    const call = this.calls.length;
    if (this.errors.has(call)) return Promise.reject(new Error('secret validator failure'));
    const failed = this.failCalls.has(call);
    this.sequence += 1;
    const evidence = evidenceSchema.parse({
      schemaVersion: 1,
      evidenceId: this.duplicateEvidence
        ? 'ev-slop-001'
        : `ev-slop-${String(this.sequence).padStart(3, '0')}`,
      ...(expectedDiffSha === undefined || this.wrongDiff.has(call)
        ? {}
        : { diffSha: expectedDiffSha }),
      runId: this.wrongRun ? '8c9e6679-7425-40de-944b-e07fc1f90ae7' : context.runId,
      ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      planRevision: context.planRevision,
      repoBase: context.repoBase,
      ...(context.resultCommit === undefined ? {} : { resultCommit: context.resultCommit }),
      argv: spec.argv,
      cwd: spec.cwd,
      startedAt: AT,
      endedAt: AT,
      ...(failed ? { exitCode: 1 } : { exitCode: 0 }),
      status: failed ? 'fail' : 'pass',
      ...(this.failedTests.has(call)
        ? { testResults: { passed: 1, failed: 1, skipped: 0 } }
        : this.skippedOnly.has(call)
          ? { testResults: { passed: 0, failed: 0, skipped: 3 } }
          : {}),
      artifacts: [],
    });
    this.onCall?.(call);
    return Promise.resolve(evidence);
  }
}

const cleanup = (
  input: {
    readonly workspace?: FakeWorkspace;
    readonly planner?: FakePlanner;
    readonly executor?: FakeExecutor;
    readonly validator?: FakeValidator;
    readonly timeoutMs?: number;
  } = {},
): {
  readonly qa: SlopCleanup;
  readonly workspace: FakeWorkspace;
  readonly planner: FakePlanner;
  readonly executor: FakeExecutor;
  readonly validator: FakeValidator;
} => {
  const workspace = input.workspace ?? new FakeWorkspace(BASELINE);
  const planner = input.planner ?? new FakePlanner(() => ({ items: [item('one')] }));
  const executor = input.executor ?? new FakeExecutor(() => ({ changedFiles: ['src/a.ts'] }));
  const validator = input.validator ?? new FakeValidator();
  return {
    qa: new SlopCleanup({
      workspace,
      planner,
      executor,
      validator,
      clock: new ManualClock(AT),
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    }),
    workspace,
    planner,
    executor,
    validator,
  };
};

describe('SlopCleanup', () => {
  it('applies a planned pass and verifies it against the baseline', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      return { changedFiles: ['src/a.ts'], evidenceIds: ['ev-edit-001'] };
    });
    const { qa, planner, validator } = cleanup({ workspace, executor });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'cleaned',
      reason: 'all-passes-verified',
      baseline: BASELINE,
      final: CLEANED,
      rollback: { attempted: false, restored: false },
    });
    expect(result.passes).toHaveLength(1);
    expect(result.passes[0]).toMatchObject({ status: 'verified', changedFiles: ['src/a.ts'] });
    expect(result.baselineEvidenceIds).toHaveLength(1);
    expect(result.verificationEvidenceIds).toHaveLength(1);
    expect(result.evidenceIds).toContain('ev-edit-001');
    expect(slopResultSchema.safeParse(result).success).toBe(true);
    expect(planner.calls).toHaveLength(1);
    expect(executor.calls).toHaveLength(1);
    expect(validator.calls).toHaveLength(2);
  });

  it('runs a successful baseline before planning and blocks a failed baseline', async () => {
    const validator = new FakeValidator({ failCalls: [1] });
    const { qa, planner, executor } = cleanup({ validator });

    const result = await qa.run(request());

    expect(result).toMatchObject({ status: 'blocked', reason: 'baseline-failed' });
    expect(result.passes).toEqual([]);
    expect(result.baselineEvidenceIds).toHaveLength(1);
    expect(planner.calls).toHaveLength(0);
    expect(executor.calls).toHaveLength(0);
  });

  it('treats an empty plan as no change without touching the workspace', async () => {
    const planner = new FakePlanner(() => ({ items: [] }));
    const { qa, executor } = cleanup({ planner });

    const result = await qa.run(request());

    expect(result).toMatchObject({ status: 'no-change', reason: 'plan-empty' });
    expect(result.passes).toEqual([]);
    expect(result.final).toEqual(BASELINE);
    expect(executor.calls).toHaveLength(0);
  });

  it('rejects a plan that names a path outside the declared scope', async () => {
    const planner = new FakePlanner(() => ({ items: [item('outside', 'src/outside.ts')] }));
    const { qa, executor } = cleanup({ planner });

    const result = await qa.run(request());

    expect(result).toMatchObject({ status: 'blocked', reason: 'plan-invalid' });
    expect(executor.calls).toHaveLength(0);
  });

  it('rejects a plan longer than the configured pass bound', async () => {
    const planner = new FakePlanner(() => ({
      items: [item('one'), item('two', 'src/b.ts')],
    }));
    const { qa, executor } = cleanup({ planner });

    const result = await qa.run(request({ maxPasses: 1 }));

    expect(result).toMatchObject({ status: 'blocked', reason: 'plan-invalid' });
    expect(executor.calls).toHaveLength(0);
  });

  it('rejects a malformed plan before execution', async () => {
    const planner = new FakePlanner(() => ({ items: [{ id: 'bad-id' }] }));
    const { qa, executor } = cleanup({ planner });

    const result = await qa.run(request());

    expect(result).toMatchObject({ status: 'blocked', reason: 'plan-invalid' });
    expect(executor.calls).toHaveLength(0);
  });

  it('rolls back a regression and keeps both baseline and regression evidence', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      return { changedFiles: ['src/a.ts'], evidenceIds: ['ev-edit-002'] };
    });
    const validator = new FakeValidator({ failCalls: [2] });
    const { qa } = cleanup({ workspace, executor, validator });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'rolled-back',
      reason: 'regression',
      final: BASELINE,
      rollback: { attempted: true, restored: true },
    });
    expect(result.passes).toHaveLength(1);
    expect(result.passes[0]?.status).toBe('regressed');
    expect(result.baselineEvidenceIds).toHaveLength(1);
    expect(result.verificationEvidenceIds).toHaveLength(1);
    expect(result.rollbackEvidenceIds).toHaveLength(1);
    expect(result.evidenceIds).toContain('ev-edit-002');
    expect(workspace.rollbackCalls).toHaveLength(1);
  });

  it('rolls back a cleanup that edits a file outside the scope', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = OUTSIDE;
      return { changedFiles: ['src/outside.ts'], evidenceIds: ['ev-edit-003'] };
    });
    const { qa } = cleanup({ workspace, executor });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'rolled-back',
      reason: 'out-of-scope',
      rollback: { attempted: true, restored: true },
    });
    expect(result.passes[0]?.status).toBe('out-of-scope');
    expect(workspace.current).toEqual(BASELINE);
  });

  it('rolls back a cleanup exception even when it is the first pass', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      throw new Error('secret executor failure');
    });
    const { qa } = cleanup({ workspace, executor });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'rolled-back',
      reason: 'apply-failed',
      rollback: { attempted: true, restored: true },
    });
    expect(result.passes[0]?.status).toBe('apply-failed');
    expect(workspace.current).toEqual(BASELINE);
  });

  it('blocks when rollback itself cannot be verified', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    workspace.rollbackError = new Error('rollback broken');
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      return { changedFiles: ['src/a.ts'] };
    });
    const validator = new FakeValidator({ failCalls: [2] });
    const { qa } = cleanup({ workspace, executor, validator });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'rollback-failed',
      final: CLEANED,
      rollback: { attempted: true, restored: false },
    });
    expect(workspace.current).toEqual(CLEANED);
  });

  it('does not invent a final snapshot when rollback and rescue snapshot both fail', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      workspace.rollbackError = new Error('rollback broken');
      workspace.snapshotError = new Error('snapshot broken');
      workspace.snapshotErrorAfter = 2;
      return { changedFiles: ['src/a.ts'] };
    });
    const validator = new FakeValidator({ failCalls: [2] });
    const { qa } = cleanup({ workspace, executor, validator });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'rollback-failed',
      rollback: { attempted: true, restored: false },
    });
    expect(result.final).toBeUndefined();
    expect(slopResultSchema.safeParse(result).success).toBe(true);
  });

  it('isolates planner input from the engine scope, context and baseline', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const planner = new FakePlanner((input) => {
      Object.assign(input.scope, { 0: 'src/outside.ts' });
      input.context.runId = '8c9e6679-7425-40de-944b-e07fc1f90ae7';
      Object.assign(input.source.files, { 0: 'src/outside.ts' });
      return { items: [item('one')] };
    });
    const executor = new FakeExecutor(() => {
      workspace.current = OUTSIDE;
      return { changedFiles: ['src/a.ts'] };
    });
    const { qa } = cleanup({ workspace, planner, executor });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      runId: RUN_ID,
      status: 'rolled-back',
      reason: 'out-of-scope',
      baseline: BASELINE,
    });
    expect(result.baseline.files).toEqual([...SCOPE]);
    expect(workspace.current).toEqual(BASELINE);
  });

  it('rolls back when an apply evidence id collides with baseline evidence', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      return { changedFiles: ['src/a.ts'], evidenceIds: ['ev-slop-001'] };
    });
    const { qa } = cleanup({ workspace, executor });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'rolled-back',
      reason: 'apply-failed',
      final: BASELINE,
    });
    expect(workspace.current).toEqual(BASELINE);
  });

  it('requires post-apply evidence to bind the validated diff digest', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      return { changedFiles: ['src/a.ts'] };
    });
    const validator = new FakeValidator({ wrongDiffCalls: [2] });
    const { qa } = cleanup({ workspace, executor, validator });

    const result = await qa.run(request());

    expect(result).toMatchObject({ status: 'rolled-back', reason: 'regression' });
    expect(workspace.current).toEqual(BASELINE);
  });

  it('rolls back a pass whose full snapshot did not change even when the digest matches', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = SAME_SHA_OTHER_FILES;
      return { changedFiles: ['src/a.ts'] };
    });
    const { qa } = cleanup({ workspace, executor });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'rolled-back',
      reason: 'stalled',
      rollback: { attempted: true, restored: true },
    });
    expect(result.passes[0]?.status).toBe('apply-failed');
    expect(workspace.current).toEqual(BASELINE);
  });

  it('rejects a baseline snapshot from a different repo base', async () => {
    const workspace = new FakeWorkspace(OTHER_BASE);
    const { qa, planner } = cleanup({ workspace });

    await expect(qa.run(request())).rejects.toMatchObject({ code: 'invalid-input' });
    expect(planner.calls).toHaveLength(0);
  });

  it('rolls back a post-apply snapshot that moved to another repo base', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = OTHER_BASE;
      return { changedFiles: ['src/a.ts'] };
    });
    const { qa } = cleanup({ workspace, executor });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'rolled-back',
      reason: 'workspace-unavailable',
      final: BASELINE,
    });
    expect(workspace.current).toEqual(BASELINE);
  });

  it('distinguishes a validator crash from a test failure', async () => {
    const baselineWorkspace = new FakeWorkspace(BASELINE);
    const baselineValidator = new FakeValidator({ errors: [1] });
    const baseline = cleanup({ workspace: baselineWorkspace, validator: baselineValidator });

    const blocked = await baseline.qa.run(request());
    expect(blocked).toMatchObject({ status: 'blocked', reason: 'validator-error' });
    expect(baseline.planner.calls).toHaveLength(0);

    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      return { changedFiles: ['src/a.ts'] };
    });
    const postValidator = new FakeValidator({ errors: [2] });
    const { qa } = cleanup({ workspace, executor, validator: postValidator });

    const rolledBack = await qa.run(request());
    expect(rolledBack).toMatchObject({
      status: 'rolled-back',
      reason: 'validator-error',
      final: BASELINE,
    });
    expect(workspace.current).toEqual(BASELINE);
  });

  it('does not treat a suite that executed no tests as passing evidence', async () => {
    const validator = new FakeValidator({ skippedOnly: [1] });
    const { qa, planner } = cleanup({ validator });

    const result = await qa.run(request());

    expect(result).toMatchObject({ status: 'blocked', reason: 'baseline-failed' });
    expect(planner.calls).toHaveLength(0);
  });

  it('rolls back when a post-apply validator reuses an existing evidence id', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      return { changedFiles: ['src/a.ts'] };
    });
    const validator = new FakeValidator({ duplicateEvidence: true });
    const { qa } = cleanup({ workspace, executor, validator });

    const result = await qa.run(request());

    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'validator-error',
      final: BASELINE,
      rollback: { attempted: true, restored: false },
    });
    expect(workspace.current).toEqual(BASELINE);
  });

  it('bounds a hung executor with a deadline', async () => {
    const executor = new FakeExecutor(() => new Promise(() => undefined));
    const { qa } = cleanup({ executor, timeoutMs: 100 });

    await expect(qa.run(request())).rejects.toMatchObject({ code: 'deadline-exceeded' });
  });

  it('treats a failed test count in a passing validator as a regression', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      return { changedFiles: ['src/a.ts'] };
    });
    const validator = new FakeValidator({ failedTests: [2] });
    const { qa } = cleanup({ workspace, executor, validator });

    const result = await qa.run(request());

    expect(result).toMatchObject({ status: 'rolled-back', reason: 'regression' });
    expect(workspace.current).toEqual(BASELINE);
  });

  it('blocks duplicate evidence ids instead of throwing a raw schema error', async () => {
    const secondSpec: ValidatorSpec = {
      schemaVersion: 1,
      validatorId: 'val-lint',
      kind: 'command',
      argv: ['node', 'lint'],
      cwd: '.',
      timeoutMs: 60_000,
    };
    const validator = new FakeValidator({ duplicateEvidence: true });
    const { qa, planner } = cleanup({ validator });

    const result = await qa.run(request({ validators: [SPEC, secondSpec] }));

    expect(result).toMatchObject({ status: 'blocked', reason: 'validator-error' });
    expect(planner.calls).toHaveLength(0);
  });

  it('treats an unbound passing evidence record as a baseline failure', async () => {
    const validator = new FakeValidator({ wrongRun: true });
    const { qa, planner } = cleanup({ validator });
    const result = await qa.run(request());

    expect(result).toMatchObject({ status: 'blocked', reason: 'baseline-failed' });
    expect(planner.calls).toHaveLength(0);
  });

  it('stops a net-zero cleanup instead of claiming a clean result', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    let pass = 0;
    const executor = new FakeExecutor(() => {
      pass += 1;
      workspace.current = pass === 1 ? CLEANED : BASELINE;
      return { changedFiles: ['src/a.ts'] };
    });
    const planner = new FakePlanner(() => ({ items: [item('one'), item('two')] }));
    const { qa } = cleanup({ workspace, planner, executor });

    const result = await qa.run(request({ maxPasses: 2 }));

    expect(result).toMatchObject({ status: 'blocked', reason: 'stalled' });
    expect(result.passes).toHaveLength(2);
    expect(result.passes.every((entry) => entry.status === 'verified')).toBe(true);
  });

  it('stops between passes, restores the baseline and records the verified pass', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const controller = new AbortController();
    const planner = new FakePlanner(() => ({ items: [item('one'), item('two')] }));
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      return { changedFiles: ['src/a.ts'] };
    });
    const validator = new FakeValidator({
      onCall: (call) => {
        if (call === 2) controller.abort();
      },
    });
    const { qa } = cleanup({ workspace, planner, executor, validator });

    const result = await qa.run(request({ maxPasses: 2 }), controller.signal);

    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'aborted',
      final: BASELINE,
      rollback: { attempted: true, restored: true },
    });
    expect(result.passes).toHaveLength(1);
    expect(result.passes[0]?.status).toBe('verified');
    expect(executor.calls).toHaveLength(1);
    expect(workspace.current).toEqual(BASELINE);
  });

  it('stops an in-flight abort and restores the baseline', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const controller = new AbortController();
    const executor = new FakeExecutor(() => {
      workspace.current = CLEANED;
      controller.abort();
      return { changedFiles: ['src/a.ts'] };
    });
    const { qa } = cleanup({ workspace, executor });

    const result = await qa.run(request(), controller.signal);

    expect(result).toMatchObject({
      status: 'rolled-back',
      reason: 'aborted',
      rollback: { attempted: true, restored: true },
    });
    expect(workspace.current).toEqual(BASELINE);
    expect(result.passes[0]?.status).toBe('regressed');
  });

  it('rejects an already aborted request before reading the workspace', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const { qa } = cleanup({ workspace });
    const controller = new AbortController();
    controller.abort();

    await expect(qa.run(request(), controller.signal)).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(workspace.snapshots).toHaveLength(0);
  });

  it('rejects a baseline that is not covered by the declared scope', async () => {
    const workspace = new FakeWorkspace(OUTSIDE);
    const { qa } = cleanup({ workspace });

    await expect(qa.run(request())).rejects.toMatchObject({ code: 'invalid-input' });
    expect(workspace.snapshots).toHaveLength(1);
  });

  it('rejects malformed requests before workspace access', async () => {
    const workspace = new FakeWorkspace(BASELINE);
    const { qa } = cleanup({ workspace });

    await expect(qa.run({ schemaVersion: 1 })).rejects.toBeInstanceOf(SlopError);
    expect(workspace.snapshots).toHaveLength(0);
  });
});
