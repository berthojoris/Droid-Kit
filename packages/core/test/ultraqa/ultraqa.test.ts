import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CommandValidator,
  PortError,
  ULTRAQA_SCENARIOS,
  UltraQa,
  UltraQaError,
  evidenceSchema,
  runContextSchema,
  ultraQaRequestSchema,
  validatorSpecSchema,
  type Evidence,
  type EvidenceStatus,
  type RunContext,
  type TestResults,
  type UltraQaCleanupInput,
  type UltraQaCleanupPort,
  type UltraQaRepairInput,
  type UltraQaRepairPort,
  type UltraQaRepairStatus,
  type ValidatorPort,
  type ValidatorSpec,
  ultraQaResultSchema,
} from '../../src/index.js';
import { ManualClock } from '../../src/testing/index.js';

const NODE = process.execPath;
const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_RUN_ID = '8c9e6679-7425-40de-944b-e07fc1f90ae7';
const BASE = 'a'.repeat(40);
const AT = '2024-05-01T10:00:00.000Z';

interface Script {
  readonly status: EvidenceStatus;
  readonly evidenceId?: string;
  readonly invalid?: boolean;
  readonly wrongRun?: boolean;
  readonly wrongArgv?: boolean;
  readonly wrongCwd?: boolean;
  readonly wrongTask?: boolean;
  readonly wrongCommit?: boolean;
  readonly exitCode?: number;
  readonly omitExit?: boolean;
  readonly testResults?: TestResults;
}

class ScriptedValidator implements ValidatorPort {
  readonly calls: { readonly spec: ValidatorSpec; readonly context: RunContext }[] = [];
  private readonly scripts: Map<string, Script[]>;
  private sequence = 0;

  constructor(scripts: Record<string, readonly Script[]> = {}) {
    this.scripts = new Map(
      Object.entries(scripts).map(([id, outcomes]) => [
        id,
        outcomes.map((entry) => ({ ...entry })),
      ]),
    );
  }

  evaluate(spec: ValidatorSpec, context: RunContext, signal: AbortSignal): Promise<Evidence> {
    this.calls.push({ spec, context });
    if (signal.aborted) return Promise.reject(new PortError('aborted', 'cancelled'));
    const outcomes = this.scripts.get(spec.validatorId) ?? [{ status: 'pass' }];
    const outcome = outcomes.length > 1 ? outcomes.shift() : outcomes[0];
    if (outcome === undefined) return Promise.reject(new Error('missing scripted outcome'));
    if (outcome.invalid === true) return Promise.resolve({ schemaVersion: 1 } as Evidence);
    this.sequence += 1;
    const exitCode =
      outcome.omitExit === true
        ? undefined
        : (outcome.exitCode ??
          (outcome.status === 'pass' ? 0 : outcome.status === 'fail' ? 1 : undefined));
    return Promise.resolve(
      evidenceSchema.parse({
        schemaVersion: 1,
        evidenceId: outcome.evidenceId ?? `ev-${String(this.sequence).padStart(3, '0')}`,
        runId: outcome.wrongRun === true ? OTHER_RUN_ID : context.runId,
        taskId: outcome.wrongTask === true ? 'other-task' : context.taskId,
        planRevision: context.planRevision,
        repoBase: context.repoBase,
        ...(outcome.wrongCommit === true
          ? { resultCommit: 'b'.repeat(40) }
          : context.resultCommit === undefined
            ? {}
            : { resultCommit: context.resultCommit }),
        argv: outcome.wrongArgv === true ? ['different'] : spec.argv,
        cwd: outcome.wrongCwd === true ? 'other' : spec.cwd,
        startedAt: AT,
        endedAt: AT,
        ...(exitCode === undefined ? {} : { exitCode }),
        ...(outcome.testResults === undefined ? {} : { testResults: outcome.testResults }),
        status: outcome.status,
        artifacts: [],
      }),
    );
  }
}

class RecordingRepair implements UltraQaRepairPort {
  readonly calls: UltraQaRepairInput[] = [];
  private readonly statuses: UltraQaRepairStatus[];

  constructor(statuses: readonly UltraQaRepairStatus[] = ['repaired']) {
    this.statuses = [...statuses];
  }

  repair(input: UltraQaRepairInput): Promise<{ status: UltraQaRepairStatus }> {
    this.calls.push(input);
    return Promise.resolve({ status: this.statuses.shift() ?? 'repaired' });
  }
}

class RecordingCleanup implements UltraQaCleanupPort {
  readonly calls: UltraQaCleanupInput[] = [];
  error: Error | undefined;

  cleanup(input: UltraQaCleanupInput): Promise<void> {
    this.calls.push(input);
    return this.error === undefined ? Promise.resolve() : Promise.reject(this.error);
  }
}

const validator = (
  flag: string,
  scenario: string,
  id: string,
): { flag: string; scenario: string; spec: ValidatorSpec } => ({
  flag,
  scenario,
  spec: validatorSpecSchema.parse({
    schemaVersion: 1,
    validatorId: id,
    kind: 'command',
    argv: [NODE, '-e', 'process.exit(0)'],
    cwd: '.',
    timeoutMs: 60_000,
  }),
});

const request = (
  validators: readonly { flag: string; scenario: string; spec: ValidatorSpec }[],
  overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
  schemaVersion: 1,
  context: context(),
  validators,
  ...overrides,
});

let workspace: string;

const context = (root = workspace): RunContext =>
  runContextSchema.parse({
    schemaVersion: 1,
    runId: RUN_ID,
    projectRoot: root,
    worktreePath: root,
    planRevision: 2,
    repoBase: BASE,
    taskId: 'T037-qa',
  });

describe('UltraQa', () => {
  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'omd ultraqa '));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('passes a covered hostile scenario matrix and cleans up once', async () => {
    const expectedScenarios = [
      'normal',
      'malformed-input',
      'unicode-input',
      'interruption',
      'resume-cancel',
      'stale-state',
      'dirty-worktree',
      'hung-command',
      'flaky-test',
      'deceptive-success',
      'injection',
    ];
    expect(ULTRAQA_SCENARIOS).toEqual(expectedScenarios);
    const validators = expectedScenarios.map((scenario, index) =>
      validator('tests', scenario, `val-${String(index)}`),
    );
    const source = new ScriptedValidator();
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup });

    const result = await qa.run(request(validators, { requireScenarioCoverage: true }));

    expect(result).toMatchObject({
      status: 'passed',
      reason: 'all-validators-passed',
      cleanup: { status: 'passed' },
      coverage: { enforced: true, missing: [] },
    });
    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0]?.evidence).toHaveLength(expectedScenarios.length);
    expect(result.coverage.covered).toEqual(expectedScenarios);
    expect(source.calls).toHaveLength(expectedScenarios.length);
    expect(cleanup.calls).toHaveLength(1);
  });

  it('blocks a matrix gap before executing any validator', async () => {
    const source = new ScriptedValidator();
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup });

    const result = await qa.run(
      request([validator('tests', 'normal', 'val-normal')], { requireScenarioCoverage: true }),
    );

    expect(result).toMatchObject({
      status: 'blocked',
      reason: 'scenario-coverage-missing',
      cycles: [],
    });
    expect(result.coverage.missing).toHaveLength(ULTRAQA_SCENARIOS.length - 1);
    expect(source.calls).toHaveLength(0);
    expect(cleanup.calls).toHaveLength(1);
  });

  it('reports a partial matrix without enforcing it when requested', async () => {
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: new ScriptedValidator(), cleanup });

    const result = await qa.run(
      request([validator('tests', 'normal', 'val-normal')], { requireScenarioCoverage: false }),
    );

    expect(result.status).toBe('passed');
    expect(result.coverage).toMatchObject({ enforced: false });
    expect(result.coverage.missing).toHaveLength(ULTRAQA_SCENARIOS.length - 1);
  });

  it('repairs a real failure and reruns the validator', async () => {
    const source = new ScriptedValidator({ 'val-fail': [{ status: 'fail' }, { status: 'pass' }] });
    const repair = new RecordingRepair(['repaired']);
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup, repair });

    const result = await qa.run(request([validator('tests', 'normal', 'val-fail')]));

    expect(result).toMatchObject({
      status: 'passed',
      reason: 'all-validators-passed',
      cleanup: { status: 'passed' },
    });
    expect(result.cycles).toHaveLength(2);
    expect(result.cycles[0]?.repair).toBe('repaired');
    expect(result.cycles[0]?.failures[0]).toMatchObject({ validatorId: 'val-fail', cycle: 1 });
    expect(result.cycles[1]?.failures).toEqual([]);
    expect(repair.calls).toHaveLength(1);
    expect(repair.calls[0]).toMatchObject({
      runId: RUN_ID,
      cycle: 1,
      failures: [{ validatorId: 'val-fail', cycle: 1, status: 'fail' }],
    });
    expect(repair.calls[0]?.evidence[0]?.evidenceId).toBe('ev-001');
    expect(cleanup.calls).toHaveLength(1);
  });

  it('does not rerun a failure when repair makes no change', async () => {
    const source = new ScriptedValidator({ 'val-fail': [{ status: 'fail' }] });
    const repair = new RecordingRepair(['no-change']);
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup, repair });

    const result = await qa.run(request([validator('tests', 'normal', 'val-fail')]));

    expect(result).toMatchObject({ status: 'failed', reason: 'repair-no-change' });
    expect(result.cycles).toHaveLength(1);
    expect(source.calls).toHaveLength(1);
    expect(result.flakyValidatorIds).toEqual([]);
    expect(cleanup.calls).toHaveLength(1);
  });

  it('blocks when the repair adapter reports blocked', async () => {
    const source = new ScriptedValidator({ 'val-fail': [{ status: 'fail' }] });
    const repair = new RecordingRepair(['blocked']);
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup, repair });

    const result = await qa.run(request([validator('tests', 'normal', 'val-fail')]));

    expect(result).toMatchObject({ status: 'blocked', reason: 'repair-blocked' });
    expect(result.cycles[0]?.repair).toBe('blocked');
    expect(cleanup.calls).toHaveLength(1);
  });

  it('stops at five cycles even when repair keeps claiming a fix', async () => {
    const source = new ScriptedValidator({ 'val-fail': [{ status: 'fail' }] });
    const repair = new RecordingRepair([
      'repaired',
      'repaired',
      'repaired',
      'repaired',
      'repaired',
    ]);
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup, repair });

    const result = await qa.run(request([validator('tests', 'normal', 'val-fail')]));

    expect(result).toMatchObject({ status: 'failed', reason: 'max-cycles-exceeded' });
    expect(result.cycles).toHaveLength(5);
    expect(result.cycles.at(-1)?.repair).toBe('not-attempted');
    expect(result.failures).toHaveLength(5);
    expect(repair.calls).toHaveLength(4);
    expect(source.calls).toHaveLength(5);
    expect(cleanup.calls).toHaveLength(1);
  });

  it('does not turn a pass-then-fail flaky validator green', async () => {
    const source = new ScriptedValidator({
      'val-a': [{ status: 'pass' }, { status: 'fail' }, { status: 'pass' }],
      'val-b': [{ status: 'fail' }, { status: 'pass' }, { status: 'pass' }],
    });
    const repair = new RecordingRepair(['repaired', 'repaired']);
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup, repair });

    const result = await qa.run(
      request([validator('tests', 'normal', 'val-a'), validator('tests', 'normal', 'val-b')]),
    );

    expect(result).toMatchObject({ status: 'failed', reason: 'flaky-validators' });
    expect(result.flakyValidatorIds).toEqual(['val-a']);
    expect(result.cycles).toHaveLength(3);
    expect(result.cycles[2]?.failures).toEqual([]);
    expect(repair.calls[0]?.failures).toEqual([
      expect.objectContaining({ validatorId: 'val-b', cycle: 1 }),
    ]);
    expect(repair.calls[1]?.failures).toEqual([
      expect.objectContaining({ validatorId: 'val-a', cycle: 2 }),
    ]);
    expect(cleanup.calls).toHaveLength(1);
  });

  it('a cleanup failure blocks an otherwise passing run', async () => {
    const cleanup = new RecordingCleanup();
    cleanup.error = new Error('cleanup failed');
    const qa = new UltraQa({ validator: new ScriptedValidator(), cleanup });

    const result = await qa.run(request([validator('tests', 'normal', 'val-ok')]));

    expect(result).toMatchObject({ status: 'blocked', reason: 'cleanup-failed' });
    expect(result.cleanup).toEqual({ status: 'failed' });
    expect(cleanup.calls).toHaveLength(1);
  });

  it('stops on an already aborted signal and still cleans temporary data', async () => {
    const controller = new AbortController();
    controller.abort();
    const source = new ScriptedValidator();
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup });

    const result = await qa.run(
      request([validator('tests', 'normal', 'val-ok')]),
      controller.signal,
    );

    expect(result).toMatchObject({ status: 'blocked', reason: 'aborted', cycles: [] });
    expect(source.calls).toHaveLength(0);
    expect(cleanup.calls).toHaveLength(1);
    expect(cleanup.calls[0]?.aborted).toBe(true);
  });

  it('stops an in-flight abort and still cleans up temporary data', async () => {
    const controller = new AbortController();
    const cleanup = new RecordingCleanup();
    const hanging: ValidatorPort = {
      evaluate: (_spec, _context, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(new PortError('aborted', 'cancelled'));
            },
            { once: true },
          );
          setTimeout(() => {
            controller.abort();
          }, 10);
        }),
    };
    const qa = new UltraQa({ validator: hanging, cleanup });

    const result = await qa.run(
      request([validator('tests', 'normal', 'val-hanging')]),
      controller.signal,
    );

    expect(result).toMatchObject({ status: 'blocked', reason: 'aborted' });
    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0]?.evidence).toEqual([]);
    expect(cleanup.calls[0]?.aborted).toBe(true);
  });

  it('blocks when a validator returns a non-passing unknown result', async () => {
    const source = new ScriptedValidator({ 'val-unknown': [{ status: 'unknown' }] });
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup });

    const result = await qa.run(request([validator('tests', 'normal', 'val-unknown')]));

    expect(result).toMatchObject({ status: 'blocked', reason: 'evidence-not-passed' });
    expect(result.failures[0]).toMatchObject({ status: 'unknown', origin: 'evidence' });
    expect(cleanup.calls).toHaveLength(1);
  });

  it('rejects a pass that contradicts its own exit or test results', async () => {
    const source = new ScriptedValidator({
      'val-exit': [{ status: 'pass', exitCode: 1 }],
      'val-tests': [{ status: 'pass', testResults: { passed: 1, failed: 2, skipped: 0 } }],
      'val-no-exit': [{ status: 'pass', omitExit: true }],
    });
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup });

    const result = await qa.run(
      request([
        validator('tests', 'normal', 'val-exit'),
        validator('tests', 'normal', 'val-tests'),
        validator('tests', 'normal', 'val-no-exit'),
      ]),
    );

    expect(result).toMatchObject({ status: 'blocked', reason: 'invalid-evidence' });
    expect(result.failures.map((entry) => entry.validatorId)).toEqual([
      'val-exit',
      'val-tests',
      'val-no-exit',
    ]);
    expect(result.failures.every((entry) => entry.origin === 'invalid-evidence')).toBe(true);
    expect(cleanup.calls).toHaveLength(1);
  });

  it('does not call an adapter failure a flaky validation result', async () => {
    const source = new ScriptedValidator({
      'val-a': [{ status: 'pass' }, { status: 'pass', invalid: true }],
      'val-b': [{ status: 'fail' }, { status: 'pass' }],
    });
    const repair = new RecordingRepair(['repaired']);
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup, repair });

    const result = await qa.run(
      request([validator('tests', 'normal', 'val-a'), validator('tests', 'normal', 'val-b')]),
    );

    expect(result).toMatchObject({ status: 'blocked', reason: 'invalid-evidence' });
    expect(result.flakyValidatorIds).toEqual([]);
    expect(cleanup.calls).toHaveLength(1);
  });

  it('enforces green-result invariants at the schema boundary', async () => {
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: new ScriptedValidator(), cleanup });
    const passing = await qa.run(request([validator('tests', 'normal', 'val-ok')]));

    expect(() => ultraQaResultSchema.parse({ ...passing, cleanup: { status: 'failed' } })).toThrow(
      /passed result/,
    );
    expect(() => ultraQaResultSchema.parse({ ...passing, flakyValidatorIds: ['val-ok'] })).toThrow(
      /passed result/,
    );
    expect(() => ultraQaResultSchema.parse({ ...passing, cycles: [] })).toThrow(/passed result/);
  });

  it('blocks unbound or invalid evidence instead of trusting a pass string', async () => {
    const source = new ScriptedValidator({
      'val-run': [{ status: 'pass', wrongRun: true }],
      'val-argv': [{ status: 'pass', wrongArgv: true }],
      'val-cwd': [{ status: 'pass', wrongCwd: true }],
      'val-task': [{ status: 'pass', wrongTask: true }],
      'val-commit': [{ status: 'pass', wrongCommit: true }],
      'val-invalid': [{ status: 'pass', invalid: true }],
      'val-dup-a': [{ status: 'pass', evidenceId: 'ev-duplicate' }],
      'val-dup-b': [{ status: 'pass', evidenceId: 'ev-duplicate' }],
    });
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup });
    const ids = [
      'val-run',
      'val-argv',
      'val-cwd',
      'val-task',
      'val-commit',
      'val-invalid',
      'val-dup-a',
      'val-dup-b',
    ];

    const result = await qa.run(request(ids.map((id) => validator('tests', 'normal', id))));

    expect(result).toMatchObject({ status: 'blocked', reason: 'invalid-evidence' });
    for (const id of ids) {
      expect(result.failures).toContainEqual(
        expect.objectContaining({ validatorId: id, origin: 'invalid-evidence' }),
      );
    }
    expect(result.failures).toHaveLength(ids.length);
    expect(cleanup.calls).toHaveLength(1);
  });

  it('blocks an adapter exception without exposing its text', async () => {
    const cleanup = new RecordingCleanup();
    const failing: ValidatorPort = {
      evaluate: () => Promise.reject(new Error('secret adapter failure')),
    };
    const qa = new UltraQa({ validator: failing, cleanup });

    const result = await qa.run(request([validator('tests', 'normal', 'val-error')]));

    expect(result).toMatchObject({ status: 'blocked', reason: 'validator-error' });
    expect(result.failures[0]).toMatchObject({ origin: 'validator-error', status: 'unknown' });
    expect(JSON.stringify(result)).not.toContain('secret adapter failure');
    expect(cleanup.calls).toHaveLength(1);
  });

  it('selects only the requested validator flags', async () => {
    const source = new ScriptedValidator({ 'val-build': [{ status: 'fail' }] });
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup });

    const result = await qa.run(
      request(
        [validator('tests', 'normal', 'val-tests'), validator('build', 'normal', 'val-build')],
        { flags: ['tests'] },
      ),
    );

    expect(result).toMatchObject({ status: 'passed' });
    expect(source.calls.map((call) => call.spec.validatorId)).toEqual(['val-tests']);
    expect(cleanup.calls).toHaveLength(1);
  });

  it('rejects malformed requests, duplicate ids/flags and an empty flag selection', async () => {
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: new ScriptedValidator(), cleanup });
    const duplicate = validator('tests', 'normal', 'val-dup');
    const duplicateRequest = request([duplicate, validator('build', 'normal', 'val-dup')]);
    const duplicateFlagRequest = request([duplicate], { flags: ['tests', 'tests'] });

    expect(() => ultraQaRequestSchema.parse(duplicateRequest)).toThrow(
      /validator ids must be unique/,
    );
    expect(() => ultraQaRequestSchema.parse(duplicateFlagRequest)).toThrow(/flags must be unique/);
    await expect(qa.run(duplicateRequest)).rejects.toBeInstanceOf(UltraQaError);
    await expect(
      qa.run(request([validator('tests', 'normal', 'val-only')], { flags: [] })),
    ).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(
      qa.run(request([validator('build', 'normal', 'val-build')], { flags: ['tests'] })),
    ).rejects.toMatchObject({ code: 'invalid-input' });
    expect(cleanup.calls).toHaveLength(0);
  });

  it('does not report a real command timeout as green', async () => {
    const source = new CommandValidator({
      clock: new ManualClock(AT),
      newEvidenceId: () => 'ev-timeout',
    });
    const cleanup = new RecordingCleanup();
    const qa = new UltraQa({ validator: source, cleanup });
    const spec = validatorSpecSchema.parse({
      schemaVersion: 1,
      validatorId: 'val-timeout',
      kind: 'command',
      argv: [NODE, '-e', 'setTimeout(() => process.exit(0), 5000)'],
      cwd: '.',
      timeoutMs: 200,
    });

    const result = await qa.run(request([{ flag: 'tests', scenario: 'hung-command', spec }]));

    expect(result).toMatchObject({ status: 'failed', reason: 'repair-unavailable' });
    expect(result.cycles[0]?.evidence[0]).toMatchObject({
      status: 'fail',
      notes: 'command timed out',
    });
    expect(result.cycles[0]?.evidence[0]?.exitCode).toBeUndefined();
    expect(cleanup.calls).toHaveLength(1);
  });

  it('repairs a real fixture failure through a real command validator', async () => {
    const script = path.join(workspace, 'check.mjs');
    const fix = path.join(workspace, 'fix.txt');
    await writeFile(
      script,
      [
        "import { readFileSync } from 'node:fs';",
        "try { if (readFileSync(new URL('./fix.txt', import.meta.url), 'utf8').trim() !== 'fixed') process.exit(1); } catch { process.exit(1); }",
        'process.exit(0);',
      ].join('\n'),
    );
    const source = new CommandValidator({
      clock: new ManualClock(AT),
      newEvidenceId: (() => {
        let index = 0;
        return () => `ev-real-${String((index += 1))}`;
      })(),
    });
    const cleanup = new RecordingCleanup();
    const repair: UltraQaRepairPort = {
      repair: async () => {
        await writeFile(fix, 'fixed\n');
        return { status: 'repaired' };
      },
    };
    const qa = new UltraQa({ validator: source, cleanup, repair });
    const spec = validatorSpecSchema.parse({
      schemaVersion: 1,
      validatorId: 'val-real',
      kind: 'command',
      argv: [NODE, 'check.mjs'],
      cwd: '.',
      timeoutMs: 60_000,
    });

    const result = await qa.run(request([{ flag: 'tests', scenario: 'normal', spec }]));

    expect(result).toMatchObject({ status: 'passed', reason: 'all-validators-passed' });
    expect(result.cycles.map((cycle) => cycle.evidence[0]?.status)).toEqual(['fail', 'pass']);
    expect(await readFile(fix, 'utf8')).toBe('fixed\n');
    expect(cleanup.calls).toHaveLength(1);
  });
});
