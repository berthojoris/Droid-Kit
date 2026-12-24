import type { PlanCard } from '../conformance/index.js';
import { compareOpaqueIds, type Task } from '../domain/index.js';
import { GoalError, type GoalRecord } from '../goal/index.js';
import { assertPlanBinding, readyTaskIds } from '../goal/engine.js';

import { UltragoalError } from './errors.js';
import {
  goalFinalGateEvidenceSchema,
  teamTaskResultSchema,
  ultragoalConfigSchema,
  type GoalFinalGateEvidence,
  type TeamTaskResult,
  type UltragoalLoopOptions,
  type UltragoalRunResult,
} from './types.js';

const taskSummary = (
  taskId: string,
  status: 'running' | 'completed' | 'blocked' | 'failed',
): string => `task ${taskId} ${status}`;

const normalizeScope = (platform: NodeJS.Platform, value: string): string => {
  const normalized = value.replaceAll('\\', '/').replace(/\/+$/, '');
  return platform === 'win32' || platform === 'darwin' ? normalized.toLowerCase() : normalized;
};

const scopeOverlaps = (
  platform: NodeJS.Platform,
  left: readonly string[],
  right: readonly string[],
): boolean => {
  if (left.length === 0 || right.length === 0) return false;
  for (const a of left) {
    const first = normalizeScope(platform, a);
    for (const b of right) {
      const second = normalizeScope(platform, b);
      if (first === second) return true;
      if (first.startsWith(`${second}/`) || second.startsWith(`${first}/`)) return true;
    }
  }
  return false;
};

const taskById = (goal: GoalRecord, taskId: string): Task => {
  const task = goal.tasks.find((candidate) => candidate.id === taskId);
  if (task === undefined) throw new UltragoalError('state-invalid', 'goal task disappeared');
  return task;
};

const failureSummary = (): string => 'team bridge failed to return a valid task result';

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

const mapGoalError = (error: unknown): UltragoalError => {
  if (error instanceof UltragoalError) return error;
  if (error instanceof GoalError) {
    const code =
      error.code === 'goal-missing'
        ? 'goal-missing'
        : error.code === 'gate-blocked' ||
            error.code === 'approval-missing' ||
            error.code === 'stale-evidence'
          ? 'gate-blocked'
          : error.code === 'state-invalid'
            ? 'state-invalid'
            : error.code === 'io'
              ? 'io'
              : 'invalid-input';
    return new UltragoalError(code, error.message, {
      cause: error,
      blockers: error.blockers,
    });
  }
  return new UltragoalError('state-invalid', 'goal state could not be loaded', { cause: error });
};

const mapTaskError = (): TeamTaskResult => ({
  status: 'failed',
  evidenceIds: [],
  summary: failureSummary(),
});

/**
 * Runs one goal's DAG through a team bridge, checkpointing each task before and after execution.
 * The goal ledger is the source of truth: every mutation reloads the current revision, completed
 * tasks are never dispatched twice, and only the strict cleanup/review/invariant gate can close it.
 */
export class UltragoalLoop {
  private readonly options: UltragoalLoopOptions;
  private readonly maxParallel: number;
  private readonly maxTasksPerRun: number;
  private readonly platform: NodeJS.Platform;
  private active: Promise<UltragoalRunResult> | undefined;

  constructor(options: UltragoalLoopOptions) {
    const config = ultragoalConfigSchema.safeParse({
      maxParallel: options.maxParallel ?? 1,
      maxTasksPerRun: options.maxTasksPerRun ?? 64,
    });
    if (!config.success) {
      throw new UltragoalError('invalid-input', 'ultragoal loop configuration is invalid');
    }
    this.options = options;
    this.maxParallel = config.data.maxParallel;
    this.maxTasksPerRun = config.data.maxTasksPerRun;
    this.platform = options.platform ?? process.platform;
  }

  run(signal?: AbortSignal): Promise<UltragoalRunResult> {
    if (this.active !== undefined) {
      return Promise.reject(new UltragoalError('busy', 'an ultragoal run is already active'));
    }
    const effective = signal ?? new AbortController().signal;
    const run = this.runLoop(effective).finally(() => {
      this.active = undefined;
    });
    this.active = run;
    return run;
  }

  private async runLoop(signal: AbortSignal): Promise<UltragoalRunResult> {
    if (isAborted(signal)) throw new UltragoalError('aborted', 'ultragoal run was cancelled');
    let goal = await this.loadGoal();
    const card = this.planCard(goal);
    if (goal.status === 'completed') {
      return {
        goal,
        status: 'completed',
        executedTaskIds: [],
        remainingTaskIds: [],
      };
    }
    const executedTaskIds: string[] = [];
    let dispatched = 0;

    while (dispatched < this.maxTasksPerRun) {
      if (isAborted(signal)) throw new UltragoalError('aborted', 'ultragoal run was cancelled');
      const ready = this.selectBatch(goal);
      if (ready.length === 0) break;
      const batch = ready.slice(0, this.maxTasksPerRun - dispatched);
      const running: Task[] = [];

      try {
        for (const task of batch) {
          if (isAborted(signal)) throw new UltragoalError('aborted', 'ultragoal run was cancelled');
          goal = await this.checkpoint({
            taskId: task.id,
            status: 'running',
            evidenceIds: [],
            summary: taskSummary(task.id, 'running'),
            expectedRevision: goal.revision,
          });
          running.push(taskById(goal, task.id));
        }
        dispatched += batch.length;
        if (isAborted(signal)) throw new UltragoalError('aborted', 'ultragoal run was cancelled');

        const results = await Promise.all(
          running.map(async (task) => {
            try {
              const result = await this.options.bridge.execute({ goal, task, signal });
              return { taskId: task.id, result };
            } catch {
              return { taskId: task.id, result: mapTaskError() };
            }
          }),
        );

        let batchTerminal: 'blocked' | 'failed' | undefined;
        for (const outcome of results) {
          goal = await this.loadGoal();
          const current = taskById(goal, outcome.taskId);
          if (current.status !== 'running') {
            throw new UltragoalError(
              'state-invalid',
              `task ${outcome.taskId} changed while the bridge was running`,
            );
          }
          if (isAborted(signal)) throw new UltragoalError('aborted', 'ultragoal run was cancelled');
          const parsed = teamTaskResultSchema.safeParse(outcome.result);
          if (!parsed.success) {
            goal = await this.checkpoint({
              taskId: outcome.taskId,
              status: 'failed',
              evidenceIds: [],
              summary: taskSummary(outcome.taskId, 'failed'),
              expectedRevision: goal.revision,
            });
            batchTerminal = 'failed';
            continue;
          }
          const result = parsed.data;
          const checkpointStatus = result.status;
          try {
            goal = await this.checkpoint({
              taskId: outcome.taskId,
              status: checkpointStatus,
              evidenceIds: checkpointStatus === 'completed' ? result.evidenceIds : [],
              summary: taskSummary(outcome.taskId, checkpointStatus),
              expectedRevision: goal.revision,
            });
          } catch (error) {
            if (
              checkpointStatus === 'completed' &&
              error instanceof UltragoalError &&
              (error.code === 'gate-blocked' || error.code === 'invalid-input')
            ) {
              goal = await this.checkpoint({
                taskId: outcome.taskId,
                status: 'failed',
                evidenceIds: [],
                summary: taskSummary(outcome.taskId, 'failed'),
                expectedRevision: goal.revision,
              });
              batchTerminal = 'failed';
              continue;
            }
            throw error;
          }
          if (checkpointStatus === 'completed') {
            executedTaskIds.push(outcome.taskId);
          } else if (checkpointStatus === 'failed') {
            batchTerminal = 'failed';
          } else if (batchTerminal !== 'failed') {
            batchTerminal = 'blocked';
          }
        }

        if (batchTerminal !== undefined) {
          return {
            goal,
            status: batchTerminal,
            executedTaskIds,
            remainingTaskIds: this.remaining(goal),
          };
        }
      } catch (error) {
        await this.settleRunning(
          running.map((task) => task.id),
          isAborted(signal) ? 'blocked' : 'failed',
        );
        throw error;
      }
    }

    goal = await this.loadGoal();
    const remaining = this.remaining(goal);
    if (remaining.length > 0) {
      if (this.selectBatch(goal).length > 0) {
        throw new UltragoalError(
          'iteration-limit',
          'the ultragoal run reached its task limit before the goal completed',
          { blockers: remaining },
        );
      }
      return {
        goal,
        status: goal.tasks.some((task) => task.status === 'failed') ? 'failed' : 'blocked',
        executedTaskIds,
        remainingTaskIds: remaining,
      };
    }
    return this.complete(goal, card, signal, executedTaskIds);
  }

  private async complete(
    goal: GoalRecord,
    card: PlanCard,
    signal: AbortSignal,
    executedTaskIds: readonly string[],
  ): Promise<UltragoalRunResult> {
    if (isAborted(signal)) throw new UltragoalError('aborted', 'ultragoal run was cancelled');
    if (this.options.finalGates === undefined) {
      throw new UltragoalError(
        'gate-blocked',
        'strict completion requires a final cleanup, verification and review gate',
        { blockers: ['no final gate runner is configured'] },
      );
    }
    let evidence: GoalFinalGateEvidence;
    try {
      const raw = await this.options.finalGates.evaluate({ goal, planCard: card, signal });
      const parsed = goalFinalGateEvidenceSchema.safeParse(raw);
      if (!parsed.success) {
        throw new UltragoalError('gate-blocked', 'final gate evidence is invalid');
      }
      evidence = parsed.data;
    } catch (error) {
      if (isAborted(signal)) throw new UltragoalError('aborted', 'ultragoal run was cancelled');
      if (error instanceof UltragoalError) throw error;
      throw new UltragoalError('gate-blocked', 'final gates did not produce completion evidence', {
        cause: error,
      });
    }
    if (isAborted(signal)) throw new UltragoalError('aborted', 'ultragoal run was cancelled');
    let completed: GoalRecord;
    try {
      completed = await this.options.store.complete({
        goalId: goal.goalId,
        expectedRevision: goal.revision,
        planCard: card,
        cleanupEvidenceId: evidence.cleanupEvidenceId,
        postCleanupVerificationEvidenceId: evidence.postCleanupVerificationEvidenceId,
        finalVerificationEvidenceId: evidence.finalVerificationEvidenceId,
        codeReviewEvidenceId: evidence.codeReviewEvidenceId,
        architectureInvariants: evidence.architectureInvariants,
      });
    } catch (error) {
      const mapped = mapGoalError(error);
      if (mapped.code === 'gate-blocked') {
        throw new UltragoalError('gate-blocked', mapped.message, {
          cause: error,
          blockers: mapped.blockers,
        });
      }
      throw mapped;
    }
    return {
      goal: completed,
      status: 'completed',
      executedTaskIds,
      remainingTaskIds: [],
    };
  }

  private async loadGoal(): Promise<GoalRecord> {
    try {
      return await this.options.store.load(this.options.goalId);
    } catch (error) {
      throw mapGoalError(error);
    }
  }

  private planCard(goal: GoalRecord): PlanCard {
    try {
      return assertPlanBinding(goal, this.options.planCard);
    } catch (error) {
      throw mapGoalError(error);
    }
  }

  private async checkpoint(input: {
    readonly taskId: string;
    readonly status: 'running' | 'completed' | 'blocked' | 'failed';
    readonly evidenceIds: readonly string[];
    readonly summary: string;
    readonly expectedRevision: number;
  }): Promise<GoalRecord> {
    try {
      return await this.options.store.checkpoint({
        goalId: this.options.goalId,
        expectedRevision: input.expectedRevision,
        taskId: input.taskId,
        status: input.status,
        evidenceIds: [...input.evidenceIds],
        summary: input.summary,
      });
    } catch (error) {
      throw mapGoalError(error);
    }
  }

  private async settleRunning(
    taskIds: readonly string[],
    status: 'blocked' | 'failed',
  ): Promise<void> {
    for (const taskId of new Set(taskIds)) {
      try {
        const goal = await this.loadGoal();
        const task = goal.tasks.find((candidate) => candidate.id === taskId);
        if (task?.status !== 'running') continue;
        await this.checkpoint({
          taskId,
          status,
          evidenceIds: [],
          summary: taskSummary(taskId, status),
          expectedRevision: goal.revision,
        });
      } catch {
        // A concurrent writer or a crash may make cleanup impossible; keep the original error.
      }
    }
  }

  private selectBatch(goal: GoalRecord): readonly Task[] {
    const ready = readyTaskIds(goal).map((taskId) => taskById(goal, taskId));
    const retryable = goal.tasks
      .filter(
        (task) =>
          task.attempts < task.maxAttempts &&
          ((task.status === 'failed' && this.options.retryFailed === true) ||
            (task.status === 'blocked' && this.options.retryBlocked === true)) &&
          task.dependencies.every(
            (dependencyId) =>
              goal.tasks.find((candidate) => candidate.id === dependencyId)?.status === 'completed',
          ),
      )
      .sort((left, right) => right.priority - left.priority || compareOpaqueIds(left.id, right.id));
    ready.push(...retryable);
    ready.sort(
      (left, right) => right.priority - left.priority || compareOpaqueIds(left.id, right.id),
    );
    const selected: Task[] = [];
    for (const task of ready) {
      if (
        selected.some((candidate) =>
          scopeOverlaps(this.platform, candidate.writePaths, task.writePaths),
        )
      ) {
        continue;
      }
      selected.push(task);
      if (selected.length >= this.maxParallel) break;
    }
    return selected;
  }

  private remaining(goal: GoalRecord): readonly string[] {
    return goal.tasks
      .filter((task) => task.status !== 'completed' && task.status !== 'superseded')
      .map((task) => task.id);
  }
}
