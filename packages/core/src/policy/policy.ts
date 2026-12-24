import type { AgentRole, AgentSpec, OmdConfig, Run, Task } from '../domain/index.js';

/** Native Droid roles that must never receive a write or execute tool through OMD. */
export const READ_ONLY_ROLES: readonly AgentRole[] = [
  'planner',
  'architect',
  'critic',
  'reviewer',
  'explore',
  'researcher',
  'verifier',
  'analyst',
  'code-reviewer',
  'vision',
];

/** Tool names treated as writes for the read-only role guard. */
export const WRITE_TOOLS: readonly string[] = ['Edit', 'Write', 'Execute', 'Bash', 'Task'];

/**
 * Non-mutating built-in tools admitted to the native Task lane. The host's read category also
 * contains tracker, agent and connector tools that can change external state, so the native lane
 * admits only this fixed baseline instead of treating every non-write name as safe.
 */
export const NATIVE_READ_ONLY_TOOLS: readonly string[] = [
  'Read',
  'Grep',
  'Glob',
  'LS',
  'WebSearch',
  'FetchUrl',
];

/** First write-capable tool in a requested allow-list, if any. */
export const findWriteTool = (tools: readonly string[]): string | undefined =>
  tools.find((tool) => WRITE_TOOLS.includes(tool));

/** First tool outside the native read-only baseline, if any. */
export const findNativeUnsafeTool = (tools: readonly string[]): string | undefined =>
  tools.find((tool) => !NATIVE_READ_ONLY_TOOLS.includes(tool));

export type PolicyDenialCode =
  | 'cancelled'
  | 'run-deadline-exceeded'
  | 'task-deadline-exceeded'
  | 'attempts-exhausted'
  | 'concurrency-exceeded'
  | 'turn-budget-exhausted'
  | 'tool-not-allowed'
  | 'read-only-role-write'
  | 'invalid-state';

export interface PolicyAllow {
  readonly allowed: true;
}

export interface PolicyDeny {
  readonly allowed: false;
  readonly code: PolicyDenialCode;
  readonly reason: string;
  /** True when retrying cannot change the outcome (cancel, org policy, malformed state). */
  readonly terminal: boolean;
}

export type PolicyDecision = PolicyAllow | PolicyDeny;

/** Runtime counters a caller must supply; no hidden process or engine state is read here. */
export interface RunBudgetState {
  readonly activeWorkers: number;
  readonly turnsUsed: number;
  readonly maxTurns?: number;
  readonly costKnown: false;
}

export interface PolicyInput {
  readonly run: Run;
  readonly config: OmdConfig;
  readonly budget: RunBudgetState;
  readonly now: Date;
  readonly task?: Task;
  readonly agent?: AgentSpec;
  readonly toolName?: string;
  readonly signal?: AbortSignal;
}

export interface BudgetSnapshot {
  readonly runDeadlineAt: string;
  readonly taskDeadlineAt: string | null;
  readonly maxWorkers: number;
  readonly maxAttempts: number;
  readonly maxTurns: number | null;
  readonly cost: {
    readonly known: false;
    readonly note: string;
  };
}

const deny = (code: PolicyDenialCode, reason: string, terminal: boolean): PolicyDeny => ({
  allowed: false,
  code,
  reason,
  terminal,
});

const deadlineFrom = (startedAt: string, timeoutMs: number): string =>
  new Date(Date.parse(startedAt) + timeoutMs).toISOString();

interface EffectiveLimits {
  readonly maxWorkers: number;
  readonly maxAttempts: number;
  readonly taskTimeoutMs: number;
  readonly runTimeoutMs: number;
}

/** Per-run budget overrides win over settings defaults; neither may widen a native policy. */
const effectiveLimits = (run: Run, config: OmdConfig): EffectiveLimits => ({
  maxWorkers: run.budget?.maxWorkers ?? config.execution.maxWorkers,
  maxAttempts: run.budget?.maxAttempts ?? config.execution.maxRetries + 1,
  taskTimeoutMs: run.budget?.taskTimeoutMs ?? config.execution.taskTimeoutMs,
  runTimeoutMs: run.budget?.runTimeoutMs ?? config.execution.runTimeoutMs,
});

/**
 * Produces the effective caps and deadlines for a run. Cost is explicitly unknown: a missing
 * measurement is never interpreted as zero, and no token or credit budget is invented.
 */
export const createBudgetSnapshot = (
  run: Run,
  config: OmdConfig,
  budget: RunBudgetState,
  task?: Task,
): BudgetSnapshot => {
  const limits = effectiveLimits(run, config);
  return {
    runDeadlineAt: deadlineFrom(run.createdAt, limits.runTimeoutMs),
    taskDeadlineAt: task === undefined ? null : deadlineFrom(task.createdAt, limits.taskTimeoutMs),
    maxWorkers: limits.maxWorkers,
    maxAttempts: limits.maxAttempts,
    maxTurns: budget.maxTurns ?? null,
    cost: {
      known: false,
      note: 'Cost and token usage are not supplied by every engine; no billing total is claimed.',
    },
  };
};

/**
 * Evaluates all local safety limits before a worker or turn is launched.
 * Cancellation is checked first: a hard stop always wins over budgets and policy.
 */
export const evaluatePolicy = (input: PolicyInput): PolicyDecision => {
  if (input.signal?.aborted === true) {
    return deny('cancelled', 'user cancellation wins over all other policy checks', true);
  }

  const nowMs = input.now.getTime();
  if (Number.isNaN(nowMs)) {
    return deny('invalid-state', 'the supplied clock is invalid', true);
  }

  const limits = effectiveLimits(input.run, input.config);
  const runDeadline = Date.parse(deadlineFrom(input.run.createdAt, limits.runTimeoutMs));
  if (nowMs >= runDeadline) {
    return deny('run-deadline-exceeded', 'the run deadline has elapsed', true);
  }

  if (input.task !== undefined) {
    const taskDeadline = Date.parse(deadlineFrom(input.task.createdAt, limits.taskTimeoutMs));
    if (nowMs >= taskDeadline) {
      return deny('task-deadline-exceeded', 'the task deadline has elapsed', true);
    }
    if (input.task.attempts >= input.task.maxAttempts) {
      return deny('attempts-exhausted', 'the task has used all permitted attempts', true);
    }
  }

  if (input.budget.activeWorkers >= limits.maxWorkers) {
    return deny('concurrency-exceeded', 'the worker cap is already in use', false);
  }

  if (input.budget.maxTurns !== undefined && input.budget.turnsUsed >= input.budget.maxTurns) {
    return deny('turn-budget-exhausted', 'the turn budget is exhausted', true);
  }

  if (input.agent !== undefined) {
    if (input.toolName !== undefined) {
      if (!input.agent.allowedTools.includes(input.toolName)) {
        return deny(
          'tool-not-allowed',
          `tool "${input.toolName}" is not in the agent tool allowlist`,
          true,
        );
      }
      if (READ_ONLY_ROLES.includes(input.agent.role) && WRITE_TOOLS.includes(input.toolName)) {
        return deny(
          'read-only-role-write',
          `role "${input.agent.role}" cannot use write tool "${input.toolName}"`,
          true,
        );
      }
    }
  }

  return { allowed: true };
};

export const FAILURE_CLASSES = [
  'engine',
  'tool',
  'validation',
  'timeout',
  'cancelled',
  'permission',
  'org-policy',
  'unknown',
] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

export interface RetryDecision {
  readonly retry: boolean;
  readonly terminal: boolean;
  readonly reconcileRequired: boolean;
  readonly reason: string;
}

/**
 * Classifies a failure after the attempt cap. Permission and organization denials are terminal:
 * retrying them cannot succeed and could repeatedly hit a protected boundary. An unknown
 * outcome is never retried automatically because the side effect may already have happened.
 */
export const classifyFailure = (
  failure: FailureClass,
  attemptsUsed: number,
  maxRetries: number,
  irreversible = false,
): RetryDecision => {
  const terminal = (reason: string): RetryDecision => ({
    retry: false,
    terminal: true,
    reconcileRequired: false,
    reason,
  });

  if (failure === 'cancelled') return terminal('the user cancelled the work');
  if (failure === 'permission') return terminal('host permission was denied');
  if (failure === 'org-policy') return terminal('organization policy denied the operation');
  if (failure === 'unknown') {
    return {
      retry: false,
      terminal: true,
      reconcileRequired: true,
      reason: 'the outcome is unknown; reconcile the engine and artifacts before retrying',
    };
  }
  if (irreversible) return terminal('the operation is irreversible and must not be retried');

  if (attemptsUsed > maxRetries) {
    return terminal('the retry budget is exhausted');
  }

  return {
    retry: true,
    terminal: false,
    reconcileRequired: false,
    reason: `retryable ${failure} failure`,
  };
};
