import { describe, expect, it } from 'vitest';

import {
  createBudgetSnapshot,
  classifyFailure,
  evaluatePolicy,
  type RunBudgetState,
} from '../../src/policy/index.js';
import { agentSpecSchema, DEFAULT_CONFIG, runSchema, taskSchema } from '../../src/domain/index.js';
import { loadValidFixture } from '../domain/fixtures.js';

const run = runSchema.parse(loadValidFixture('run.v1.json'));
const task = taskSchema.parse(loadValidFixture('task.v1.json'));
const agent = agentSpecSchema.parse(loadValidFixture('agent-spec.v1.json'));
const clock = new Date('2024-05-01T10:10:00Z');
const budget: RunBudgetState = {
  activeWorkers: 0,
  turnsUsed: 0,
  costKnown: false,
};

describe('evaluatePolicy', () => {
  it('allows a bounded task with an allowlisted tool', () => {
    expect(
      evaluatePolicy({
        run,
        task,
        config: DEFAULT_CONFIG,
        budget,
        now: clock,
        agent,
        toolName: 'Read',
      }),
    ).toEqual({ allowed: true });
  });

  it('lets cancellation win over an expired deadline and exhausted budget', () => {
    const controller = new AbortController();
    controller.abort();
    const decision = evaluatePolicy({
      run,
      task,
      config: DEFAULT_CONFIG,
      budget: { activeWorkers: 8, turnsUsed: 99, maxTurns: 1, costKnown: false },
      now: new Date('2024-05-01T23:00:00Z'),
      signal: controller.signal,
    });
    expect(decision).toMatchObject({ allowed: false, code: 'cancelled', terminal: true });
  });

  it('blocks at the run deadline', () => {
    const decision = evaluatePolicy({
      run,
      config: DEFAULT_CONFIG,
      budget,
      now: new Date('2024-05-01T12:00:00Z'),
    });
    expect(decision).toMatchObject({
      allowed: false,
      code: 'run-deadline-exceeded',
      terminal: true,
    });
  });

  it('blocks at the task deadline', () => {
    const decision = evaluatePolicy({
      run,
      task,
      config: DEFAULT_CONFIG,
      budget,
      now: new Date('2024-05-01T10:36:00Z'),
    });
    expect(decision).toMatchObject({
      allowed: false,
      code: 'task-deadline-exceeded',
      terminal: true,
    });
  });

  it('blocks after the task attempt cap', () => {
    const decision = evaluatePolicy({
      run,
      task: { ...task, attempts: task.maxAttempts },
      config: DEFAULT_CONFIG,
      budget,
      now: clock,
    });
    expect(decision).toMatchObject({ allowed: false, code: 'attempts-exhausted' });
  });

  it('blocks when every configured worker slot is active', () => {
    const decision = evaluatePolicy({
      run,
      config: DEFAULT_CONFIG,
      budget: { ...budget, activeWorkers: DEFAULT_CONFIG.execution.maxWorkers },
      now: clock,
    });
    expect(decision).toMatchObject({ allowed: false, code: 'concurrency-exceeded' });
  });

  it('blocks when the per-run worker override is in use', () => {
    const decision = evaluatePolicy({
      run: { ...run, budget: { maxWorkers: 1 } },
      config: DEFAULT_CONFIG,
      budget: { ...budget, activeWorkers: 1 },
      now: clock,
    });
    expect(decision).toMatchObject({ allowed: false, code: 'concurrency-exceeded' });
  });

  it('uses the shorter per-run deadline override', () => {
    const decision = evaluatePolicy({
      run: { ...run, budget: { runTimeoutMs: 10 * 60 * 1000 } },
      config: DEFAULT_CONFIG,
      budget,
      now: new Date('2024-05-01T10:15:00Z'),
    });
    expect(decision).toMatchObject({ allowed: false, code: 'run-deadline-exceeded' });
  });

  it('uses the shorter per-run task deadline override', () => {
    const decision = evaluatePolicy({
      run: { ...run, budget: { taskTimeoutMs: 10 * 60 * 1000 } },
      task,
      config: DEFAULT_CONFIG,
      budget,
      now: new Date('2024-05-01T10:16:00Z'),
    });
    expect(decision).toMatchObject({ allowed: false, code: 'task-deadline-exceeded' });
  });

  it('blocks when the turn budget is exhausted', () => {
    const decision = evaluatePolicy({
      run,
      config: DEFAULT_CONFIG,
      budget: { ...budget, turnsUsed: 2, maxTurns: 2 },
      now: clock,
    });
    expect(decision).toMatchObject({ allowed: false, code: 'turn-budget-exhausted' });
  });

  it('blocks a tool outside the allowlist', () => {
    const decision = evaluatePolicy({
      run,
      config: DEFAULT_CONFIG,
      budget,
      now: clock,
      agent: { ...agent, allowedTools: ['Read'] },
      toolName: 'Edit',
    });
    expect(decision).toMatchObject({ allowed: false, code: 'tool-not-allowed' });
  });

  it('blocks any tool when the allowlist is empty', () => {
    const decision = evaluatePolicy({
      run,
      config: DEFAULT_CONFIG,
      budget,
      now: clock,
      agent: { ...agent, allowedTools: [] },
      toolName: 'Read',
    });
    expect(decision).toMatchObject({ allowed: false, code: 'tool-not-allowed' });
  });

  it('blocks a write tool for a read-only role even when it is allowlisted', () => {
    const decision = evaluatePolicy({
      run,
      config: DEFAULT_CONFIG,
      budget,
      now: clock,
      agent: { ...agent, role: 'planner', allowedTools: ['Edit'] },
      toolName: 'Edit',
    });
    expect(decision).toMatchObject({ allowed: false, code: 'read-only-role-write' });
  });

  it('rejects an invalid clock instead of treating it as now', () => {
    const decision = evaluatePolicy({
      run,
      config: DEFAULT_CONFIG,
      budget,
      now: new Date(Number.NaN),
    });
    expect(decision).toMatchObject({ allowed: false, code: 'invalid-state', terminal: true });
  });
});

describe('createBudgetSnapshot', () => {
  it('derives deadlines and caps without inventing cost data', () => {
    const snapshot = createBudgetSnapshot(run, DEFAULT_CONFIG, budget);
    expect(snapshot.maxWorkers).toBe(3);
    // The run fixture overrides the default 3 total attempts (2 retries + 1) with 2.
    expect(snapshot.maxAttempts).toBe(2);
    expect(snapshot.maxTurns).toBeNull();
    expect(snapshot.runDeadlineAt).toBe('2024-05-01T12:00:00.000Z');
    expect(snapshot.taskDeadlineAt).toBeNull();
    expect(snapshot.cost.known).toBe(false);
    expect(snapshot.cost.note).toContain('not supplied');

    expect(createBudgetSnapshot(run, DEFAULT_CONFIG, budget, task).taskDeadlineAt).toBe(
      '2024-05-01T10:35:00.000Z',
    );

    const runWithoutBudget = { ...run };
    delete runWithoutBudget.budget;
    expect(createBudgetSnapshot(runWithoutBudget, DEFAULT_CONFIG, budget).maxAttempts).toBe(3);
  });
});

describe('classifyFailure', () => {
  it.each(['permission', 'org-policy', 'cancelled', 'unknown'] as const)(
    'does not retry %s',
    (failure) => {
      expect(classifyFailure(failure, 0, 2)).toMatchObject({ retry: false, terminal: true });
    },
  );

  it('requires reconciliation for an unknown outcome', () => {
    expect(classifyFailure('unknown', 0, 2)).toMatchObject({
      retry: false,
      reconcileRequired: true,
    });
  });

  it('retries a transient engine failure within the retry budget', () => {
    expect(classifyFailure('engine', 1, 2)).toEqual({
      retry: true,
      terminal: false,
      reconcileRequired: false,
      reason: 'retryable engine failure',
    });
  });

  it('stops when the retry budget is exhausted', () => {
    expect(classifyFailure('timeout', 3, 2)).toMatchObject({ retry: false, terminal: true });
  });

  it('never retries an irreversible operation', () => {
    expect(classifyFailure('timeout', 0, 2, true)).toMatchObject({
      retry: false,
      terminal: true,
    });
  });
});
