import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  CommandValidator,
  NodeGitPort,
  NodePlanCardStore,
  NodePlanStore,
  UltragoalLoop,
  WorktreeManager,
  authorizePlanExecution,
  goalSteerDirectiveSchema,
  goalTaskInputSchema,
  isPortError,
  type Evidence,
  type GoalFinalGateEvidence,
  type GoalRecord,
  type RunContext,
  type TeamTaskInput,
  type TeamTaskResult,
  type UltragoalRunResult,
  type WorktreeRecord,
} from '@droidkit/core';
import { z } from 'zod';

import { OperatorError } from '../operator.js';
import { parseWith } from './input.js';
import { reviewerSession, runLane, type LaneRuntime } from './lane.js';
import { git, runCodeReview } from './review.js';
import {
  checksSchema,
  evidenceRegistry,
  goalStore,
  invariantInputSchema,
  readExecution,
  readOwnerSession,
  writeExecution,
  writeJsonFile,
  type Execution,
  type RunTransaction,
} from './run-state.js';

const VALIDATOR = { identity: 'droidkit-command-validator' } as const;
const WORKER_TURNS = 2;

export const goalSpecSchema = z.strictObject({
  title: z.string().min(1).max(200),
  objective: z.string().min(1).max(4000),
  tasks: z.array(goalTaskInputSchema).min(1).max(64),
  checks: checksSchema,
  invariants: z.array(invariantInputSchema).min(1).max(64),
});
export type GoalSpec = z.infer<typeof goalSpecSchema>;

export const requireExecution = async (project: string, runId: string): Promise<Execution> => {
  const execution = await readExecution(project, runId);
  if (execution === undefined) {
    throw new OperatorError('blocked', 'the run has no goal yet; run "goal create" first');
  }
  return execution;
};

const loadGoal = (run: RunTransaction, execution: Execution): Promise<GoalRecord> =>
  goalStore(run.project, run.runId).load(execution.goalId);

/** Reviewers judge against what every task was asked to do, not only the one-line objective. */
const reviewObjective = (goal: GoalRecord): string =>
  [
    goal.title,
    goal.objective,
    ...goal.tasks.map((task) =>
      [
        `${task.id}: ${task.title}`,
        task.description,
        ...task.acceptanceCriteria.map((criterion) => `- ${criterion}`),
      ].join('\n'),
    ),
  ].join('\n\n');

/** Short ids keep nested checkouts below the Windows path limit. */
const worktrees = (root: string): WorktreeManager =>
  new WorktreeManager(root, {
    git: new NodeGitPort(),
    newWorktreeId: () => `w-${randomUUID().slice(0, 8)}`,
  });

/** Lets a checkout hold DroidKit state without that state showing up as a change. */
const ignoreState = async (checkout: string): Promise<void> => {
  await mkdir(path.join(checkout, '.dk'), { recursive: true });
  await writeFile(path.join(checkout, '.dk', '.gitignore'), '*\n');
};

export interface CheckOutcome {
  readonly passed: boolean;
  readonly evidence: readonly Evidence[];
  readonly failure?: string;
}

const describeFailure = (evidence: Evidence): string => {
  const command = evidence.argv.join(' ');
  if (evidence.status === 'unknown') {
    return `"${command}" could not start; commands run without a shell, so use a real executable (for npm scripts: node --run <script>)`;
  }
  return `"${command}" failed${evidence.exitCode === undefined ? '' : ` with exit code ${String(evidence.exitCode)}`}${evidence.notes === undefined ? '' : ` (${evidence.notes})`}`;
};

interface CheckTarget {
  readonly worktree: string;
  readonly base: string;
  readonly planRevision: number;
  readonly commit: string;
  readonly taskId?: string;
  readonly diffSha?: string;
}

/** Runs every command and stops at the first failure; only exit code 0 passes. */
const runChecks = async (
  run: RunTransaction,
  commands: readonly (readonly string[])[],
  timeoutMs: number,
  target: CheckTarget,
): Promise<CheckOutcome> => {
  const context: RunContext = {
    schemaVersion: 1,
    runId: run.runId,
    projectRoot: run.project,
    worktreePath: target.worktree,
    planRevision: target.planRevision,
    repoBase: target.base,
    resultCommit: target.commit,
    ...(target.taskId === undefined ? {} : { taskId: target.taskId }),
  };
  const evidence: Evidence[] = [];
  for (const [index, argv] of commands.entries()) {
    const result = await new CommandValidator().evaluate(
      {
        schemaVersion: 1,
        validatorId: `check-${String(index + 1)}`,
        kind: 'command',
        argv: [...argv],
        cwd: '.',
        timeoutMs,
      },
      context,
      run.signal,
      target.diffSha,
    );
    evidence.push(result);
    if (result.status !== 'pass') {
      return { passed: false, evidence, failure: describeFailure(result) };
    }
  }
  return { passed: true, evidence };
};

/** Persists evidence against the journal state the goal pinned, then journals its id. */
const recordEvidence = async (
  run: RunTransaction,
  goal: GoalRecord,
  entries: readonly Evidence[],
): Promise<readonly string[]> => {
  const registry = evidenceRegistry(run.project, run.runId);
  for (const evidence of entries) {
    await registry.recordEvidence({
      evidence,
      source: goal.evidenceSource,
      validator: VALIDATOR,
    });
    await run.append({
      type: 'evidence.recorded',
      payload: {
        evidenceId: evidence.evidenceId,
        status: evidence.status,
        ...(evidence.taskId === undefined ? {} : { taskId: evidence.taskId }),
      },
    });
  }
  return entries.map((evidence) => evidence.evidenceId);
};

const setupCheckout = async (
  checkout: string,
  checks: Execution['checks'],
  run: RunTransaction,
  target: Omit<CheckTarget, 'worktree'>,
): Promise<void> => {
  await ignoreState(checkout);
  const outcome = await runChecks(run, checks.setup, checks.timeoutMs, {
    ...target,
    worktree: checkout,
  });
  if (!outcome.passed) {
    throw new OperatorError('blocked', `worktree setup failed: ${outcome.failure ?? 'unknown'}`);
  }
};

/** Creates the goal and its execution worktree from an approved plan. */
export const createRunGoal = async (
  run: RunTransaction,
  planId: string,
  raw: unknown,
): Promise<{ readonly goal: GoalRecord; readonly execution: Execution }> => {
  if ((await readExecution(run.project, run.runId)) !== undefined) {
    throw new OperatorError('blocked', 'the run already has a goal; use "goal steer" to change it');
  }
  const spec = parseWith(goalSpecSchema, raw, 'goal input');
  const known = new Set(spec.tasks.map((task) => task.id));
  const foreign = Object.keys(spec.checks.tasks).filter((taskId) => !known.has(taskId));
  if (foreign.length > 0) {
    throw new OperatorError('invalid-input', `checks name unknown tasks: ${foreign.join(', ')}`);
  }
  const plan = await new NodePlanStore(run.project).load(planId);
  if (plan.plan.runId !== run.runId) {
    throw new OperatorError('invalid-input', 'the plan belongs to another run');
  }
  const baseBranch = (await git(run.project, ['branch', '--show-current'], run.signal)).trim();
  if (baseBranch === '') {
    throw new OperatorError('blocked', 'check out a branch first; HEAD is detached');
  }
  const planCard = await new NodePlanCardStore(run.project).build(planId, {
    branchPolicy: { baseBranch },
  });
  const authorization = authorizePlanExecution(planCard);
  const owner = await readOwnerSession(run.project, run.runId);

  const record: WorktreeRecord = await worktrees(run.project).create({
    runId: run.runId,
    taskId: 'goal',
    writePaths: plan.affectedPaths.map((entry) => entry.path),
    branch: authorization.executionBranch,
  });
  try {
    await setupCheckout(record.path, spec.checks, run, {
      base: record.base,
      planRevision: authorization.planRevision,
      commit: record.base,
    });
    await run.transition('ready');
    const goal = await goalStore(run.project, run.runId).create({
      runId: run.runId,
      title: spec.title,
      objective: spec.objective,
      planCard,
      createdBy: { identity: 'droid-session', sessionId: reviewerSession(owner) },
      evidenceSource: run.source(),
      tasks: spec.tasks,
    });
    const execution: Execution = {
      schemaVersion: 1,
      runId: run.runId,
      goalId: goal.goalId,
      worktreeId: record.worktreeId,
      path: record.path,
      branch: record.branch,
      base: record.base,
      planCard,
      checks: spec.checks,
      invariants: spec.invariants,
    };
    await writeExecution(run.project, execution);
    return { goal, execution };
  } catch (error) {
    // Nothing was built yet, so the empty checkout and its branch can go; a retry starts clean.
    await worktrees(run.project).remove(record.worktreeId, true);
    await git(run.project, ['branch', '-D', record.branch]).catch(() => undefined);
    throw error;
  }
};

const taskOf = (goal: GoalRecord, taskId: string): GoalRecord['tasks'][number] => {
  const task = goal.tasks.find((candidate) => candidate.id === taskId);
  if (task === undefined) throw new OperatorError('not-found', `no task ${taskId}`);
  return task;
};

export const startTask = async (run: RunTransaction, taskId: string): Promise<GoalRecord> => {
  const execution = await requireExecution(run.project, run.runId);
  const goal = await loadGoal(run, execution);
  taskOf(goal, taskId);
  const next = await goalStore(run.project, run.runId).checkpoint({
    goalId: goal.goalId,
    expectedRevision: goal.revision,
    taskId,
    status: 'running',
    evidenceIds: [],
    summary: `task ${taskId} started`,
  });
  await run.transition('executing');
  return next;
};

export const stopTask = async (
  run: RunTransaction,
  taskId: string,
  status: 'blocked' | 'failed',
  summary: string,
): Promise<GoalRecord> => {
  const execution = await requireExecution(run.project, run.runId);
  const goal = await loadGoal(run, execution);
  taskOf(goal, taskId);
  return goalStore(run.project, run.runId).checkpoint({
    goalId: goal.goalId,
    expectedRevision: goal.revision,
    taskId,
    status,
    evidenceIds: [],
    summary,
  });
};

const inScope = (file: string, scopes: readonly string[]): boolean =>
  scopes.length === 0 ||
  scopes.some((scope) => {
    const root = scope.replaceAll('\\', '/').replace(/\/+$/, '');
    return file === root || file.startsWith(`${root}/`);
  });

/** Commits pending changes after the scope check. Returns the head, changed or not. */
export const commitScoped = async (
  checkout: string,
  title: string,
  writePaths: readonly string[],
): Promise<string> => {
  const port = new NodeGitPort();
  const status = await port.status(checkout);
  const outside = status.files.filter((file) => !inScope(file, writePaths));
  if (outside.length > 0) {
    throw new OperatorError(
      'blocked',
      `changes outside the task scope: ${outside.slice(0, 5).join(', ')}`,
    );
  }
  if (status.clean) return status.head;
  const commit = await port.commit({
    worktree: checkout,
    message: title.replace(/\s+/g, ' ').trim(),
    paths: status.files,
    expectedHead: status.head,
  });
  return commit.commit;
};

const taskChecks = (execution: Execution, taskId: string): readonly (readonly string[])[] =>
  execution.checks.tasks[taskId] ?? execution.checks.final;

/** Commits the task, runs its declared checks and completes it only when they all pass. */
export const finishTask = async (
  run: RunTransaction,
  taskId: string,
  summary: string,
): Promise<{ readonly goal: GoalRecord; readonly outcome: CheckOutcome }> => {
  const execution = await requireExecution(run.project, run.runId);
  const goal = await loadGoal(run, execution);
  const task = taskOf(goal, taskId);
  if (task.status !== 'running') {
    throw new OperatorError('blocked', `task ${taskId} is ${task.status}; start it first`);
  }
  const commit = await commitScoped(execution.path, task.title, task.writePaths);
  await worktrees(run.project).verifyScope(execution.worktreeId, commit);
  const outcome = await runChecks(run, taskChecks(execution, taskId), execution.checks.timeoutMs, {
    worktree: execution.path,
    base: execution.base,
    planRevision: goal.plan.planRevision,
    commit,
    taskId,
  });
  const evidenceIds = await recordEvidence(run, goal, outcome.evidence);
  if (!outcome.passed) return { goal, outcome };
  const next = await goalStore(run.project, run.runId).checkpoint({
    goalId: goal.goalId,
    expectedRevision: goal.revision,
    taskId,
    status: 'completed',
    evidenceIds: [...evidenceIds],
    summary,
  });
  return { goal: next, outcome };
};

const steerInputSchema = z.looseObject({
  checks: checksSchema.shape.tasks.unwrap().optional(),
});

export const steerGoal = async (run: RunTransaction, raw: unknown): Promise<GoalRecord> => {
  const execution = await requireExecution(run.project, run.runId);
  const goal = await loadGoal(run, execution);
  const { checks, ...rest } = parseWith(steerInputSchema, raw, 'steer input');
  const directive = parseWith(goalSteerDirectiveSchema, rest, 'steer directive');
  const existing = Object.keys(checks ?? {}).filter((taskId) =>
    goal.tasks.some((task) => task.id === taskId),
  );
  if (existing.length > 0) {
    throw new OperatorError(
      'blocked',
      `checks of existing tasks are fixed: ${existing.join(', ')}`,
    );
  }
  const next = await goalStore(run.project, run.runId).steer({
    goalId: goal.goalId,
    expectedRevision: goal.revision,
    directive,
  });
  if (checks !== undefined) {
    await writeExecution(run.project, {
      ...execution,
      checks: { ...execution.checks, tasks: { ...execution.checks.tasks, ...checks } },
    });
  }
  return next;
};

/**
 * Cleanup check, two verification passes and an independent review of the exact diff, in the order
 * the goal ledger demands. Any failure throws, so a goal cannot close on partial evidence.
 */
const runFinalGates = async (
  run: RunTransaction,
  runtime: LaneRuntime,
  execution: Execution,
  goal: GoalRecord,
): Promise<GoalFinalGateEvidence> => {
  const status = await new NodeGitPort().status(execution.path);
  if (!status.clean) {
    throw new OperatorError(
      'blocked',
      `uncommitted files in the worktree: ${status.files.slice(0, 5).join(', ')}`,
    );
  }
  await worktrees(run.project).verifyScope(execution.worktreeId, status.head);
  const diff = await new NodeGitPort().diff({
    worktree: execution.path,
    base: execution.base,
    result: status.head,
  });
  const target: CheckTarget = {
    worktree: execution.path,
    base: execution.base,
    planRevision: goal.plan.planRevision,
    commit: status.head,
    diffSha: diff.sha256,
  };
  const gate = async (label: string, commands: readonly (readonly string[])[]): Promise<string> => {
    const outcome = await runChecks(run, commands, execution.checks.timeoutMs, target);
    const ids = await recordEvidence(run, goal, outcome.evidence);
    const last = ids.at(-1);
    if (!outcome.passed || last === undefined) {
      throw new OperatorError('blocked', `${label} failed: ${outcome.failure ?? 'no command'}`);
    }
    return last;
  };
  const cleanCheck = ['git', 'diff', '--check', execution.base, status.head];

  await run.transition('verifying');
  const cleanupEvidenceId = await gate('cleanup check', [cleanCheck]);
  const postCleanupVerificationEvidenceId = await gate('verification', execution.checks.final);
  const finalVerificationEvidenceId = await gate('final verification', execution.checks.final);

  await run.transition('reviewing-code');
  const review = await runCodeReview({
    runtime,
    worktree: execution.path,
    base: execution.base,
    result: status.head,
    objective: reviewObjective(goal),
    author: goal.createdBy,
    directory: `${run.directory}/lanes`,
    signal: run.signal,
  });
  await writeJsonFile(path.join(run.directory, `review-${status.head.slice(0, 12)}.json`), review);
  if (review.status !== 'approved') {
    throw new OperatorError('blocked', `code review: ${review.status}`, {
      candidates: review.findings.map(
        (finding) =>
          `[${finding.severity}] ${finding.path}:${String(finding.line)} ${finding.issue} Fix: ${finding.fix}`,
      ),
    });
  }
  // The lanes read this commit; the record proves the reviewed diff is still the one that closes.
  const codeReviewEvidenceId = await gate('review binding', [cleanCheck]);
  const registry = evidenceRegistry(run.project, run.runId);
  const record = await registry.readRecord(codeReviewEvidenceId, goal.evidenceSource);
  for (const [role, reviewer] of [
    ['reviewer', review.code.reviewer],
    ['architecture-reviewer', review.architecture.reviewer],
  ] as const) {
    await registry.recordReview({
      record,
      role,
      verdict: 'approve',
      reviewer,
      author: goal.createdBy,
    });
  }
  return {
    cleanupEvidenceId,
    postCleanupVerificationEvidenceId,
    finalVerificationEvidenceId,
    codeReviewEvidenceId,
    architectureInvariants: execution.invariants.map((entry) => ({
      ...entry,
      implementationEvidenceId: postCleanupVerificationEvidenceId,
      testEvidenceId: finalVerificationEvidenceId,
      reviewEvidenceId: codeReviewEvidenceId,
    })),
  };
};

export const completeRun = (run: RunTransaction, goal: GoalRecord): Promise<void> =>
  run.append({ type: 'run.completed', payload: { planRevision: goal.plan.planRevision } });

/** Returns a run whose gates failed to `executing`, so the same goal can be repaired. */
const reopen = async <T>(run: RunTransaction, action: () => Promise<T>): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    if (!run.signal.aborted) await run.transition('executing', 'the final gates did not pass');
    throw error;
  }
};

export const closeGoal = async (run: RunTransaction, runtime: LaneRuntime): Promise<GoalRecord> => {
  const execution = await requireExecution(run.project, run.runId);
  const goal = await loadGoal(run, execution);
  const open = goal.tasks.filter(
    (task) => task.status !== 'completed' && task.status !== 'superseded',
  );
  if (goal.status !== 'completed') {
    if (open.length > 0) {
      throw new OperatorError(
        'blocked',
        `unfinished tasks: ${open.map((task) => `${task.id} (${task.status})`).join(', ')}`,
      );
    }
    const completed = await reopen(run, async () => {
      const evidence = await runFinalGates(run, runtime, execution, goal);
      return goalStore(run.project, run.runId).complete({
        goalId: goal.goalId,
        expectedRevision: goal.revision,
        planCard: execution.planCard,
        ...evidence,
      });
    });
    await completeRun(run, completed);
    return completed;
  }
  await completeRun(run, goal);
  return goal;
};

const workerReplySchema = z.strictObject({
  status: z.enum(['done', 'blocked']),
  summary: z.string().min(1).max(2000),
});

const workerPrompt = (
  goal: GoalRecord,
  task: TeamTaskInput['task'],
  feedback: string,
): string => `You
are one worker on a larger goal. Work only in the current directory, which is your own checkout.

Goal: ${goal.title}
${goal.objective}

Your task: ${task.title}
${task.description}

Acceptance criteria:
${task.acceptanceCriteria.map((entry) => `- ${entry}`).join('\n')}

You may change only these paths:
${(task.writePaths.length > 0 ? task.writePaths : goal.scope).map((entry) => `- ${entry}`).join('\n')}

Rules: do not commit, push, switch branches or start other agents. Do not touch .dk. The runtime
commits your files and runs the checks itself; a change outside the listed paths is rejected.
Run a command only when you need it, and only a plain one such as a test run. The host ends your
session when it denies a command, so do not install, delete, download or chain commands.
${feedback === '' ? '' : `\nThe previous attempt was rejected: ${feedback}\nFix that problem.\n`}
When you finish, reply with one JSON object and nothing else:
{"status":"done|blocked","summary":"one or two sentences"}
`;

const createMutex = (): (<T>(action: () => Promise<T>) => Promise<T>) => {
  let tail: Promise<unknown> = Promise.resolve();
  return (action) => {
    const next = tail.then(action, action);
    tail = next.catch(() => undefined);
    return next;
  };
};

/**
 * Runs one goal task in a separate Droid session and worktree, then integrates its commits into
 * the execution worktree one task at a time. A commit that breaks the checks there is rolled back.
 */
const teamBridge = (run: RunTransaction, runtime: LaneRuntime, execution: Execution) => {
  const exclusive = createMutex();
  const port = new NodeGitPort();
  const manager = worktrees(execution.path);

  const integrate = (
    goal: GoalRecord,
    task: TeamTaskInput['task'],
    commits: readonly string[],
  ): Promise<TeamTaskResult> =>
    exclusive(async () => {
      const before = (await port.status(execution.path)).head;
      let head = before;
      const restore = async (): Promise<void> => {
        const observed = (await port.status(execution.path)).head;
        await port.reset({ worktree: execution.path, commit: before, expectedHead: observed });
      };
      try {
        for (const commit of commits) {
          head = (await port.cherryPick({ worktree: execution.path, commit, expectedHead: head }))
            .commit;
        }
        const outcome = await runChecks(
          run,
          taskChecks(execution, task.id),
          execution.checks.timeoutMs,
          {
            worktree: execution.path,
            base: execution.base,
            planRevision: goal.plan.planRevision,
            commit: head,
            taskId: task.id,
          },
        );
        const evidenceIds = await recordEvidence(run, goal, outcome.evidence);
        if (!outcome.passed) {
          await restore();
          return {
            status: 'failed',
            evidenceIds: [],
            summary: `integration rolled back: ${outcome.failure ?? 'checks failed'}`,
          };
        }
        return { status: 'completed', evidenceIds: [...evidenceIds], summary: 'integrated' };
      } catch (error) {
        await restore();
        if (isPortError(error) && error.code === 'git-conflict') {
          return { status: 'failed', evidenceIds: [], summary: 'integration conflict' };
        }
        throw error;
      }
    });

  const work = async (
    { goal, task, signal }: TeamTaskInput,
    checkout: WorktreeRecord,
  ): Promise<TeamTaskResult> => {
    let feedback = '';
    for (let turn = 1; turn <= WORKER_TURNS; turn += 1) {
      const lane = await runLane(runtime, {
        role: 'team-executor',
        taskId: task.id,
        cwd: checkout.path,
        prompt: workerPrompt(goal, task, feedback),
        schema: workerReplySchema,
        writer: true,
        directory: `${run.directory}/lanes`,
        signal,
      });
      if (lane.value.status === 'blocked') {
        return { status: 'blocked', evidenceIds: [], summary: lane.value.summary };
      }
      try {
        const commit = await commitScoped(
          checkout.path,
          task.title,
          task.writePaths.length > 0 ? task.writePaths : goal.scope,
        );
        const outcome = await runChecks(
          run,
          taskChecks(execution, task.id),
          execution.checks.timeoutMs,
          {
            worktree: checkout.path,
            base: execution.base,
            planRevision: goal.plan.planRevision,
            commit,
            taskId: task.id,
          },
        );
        if (outcome.passed) {
          const commits = (
            await git(
              checkout.path,
              ['rev-list', '--reverse', `${checkout.base}..${commit}`],
              signal,
            )
          )
            .split('\n')
            .filter((line) => line !== '');
          return await integrate(goal, task, commits);
        }
        feedback = outcome.failure ?? 'the checks failed';
      } catch (error) {
        if (!(error instanceof OperatorError) || error.code !== 'blocked') throw error;
        feedback = error.message;
      }
    }
    return { status: 'failed', evidenceIds: [], summary: feedback.slice(0, 2000) };
  };

  return {
    execute: async (input: TeamTaskInput): Promise<TeamTaskResult> => {
      const agentId = `worker-${randomUUID().slice(0, 8)}`;
      const checkout = await exclusive(() =>
        manager.create({
          runId: run.runId,
          taskId: input.task.id,
          writePaths:
            input.task.writePaths.length > 0
              ? input.task.writePaths
              : input.goal.scope.length > 0
                ? input.goal.scope
                : ['.'],
        }),
      );
      await run.append(
        {
          type: 'worker.started',
          payload: { agentId, taskId: input.task.id, backend: 'exec' },
        },
        'worker',
      );
      let summary = 'worker stopped with an error';
      try {
        await setupCheckout(checkout.path, execution.checks, run, {
          base: execution.base,
          planRevision: input.goal.plan.planRevision,
          commit: checkout.base,
        });
        const result = await work(input, checkout);
        summary = `${result.status}: ${result.summary}`;
        return result;
      } catch (error) {
        summary = error instanceof Error ? error.message : summary;
        throw error;
      } finally {
        // The commits are integrated or rejected, so the worker checkout and branch are spent.
        await exclusive(async () => {
          await manager.remove(checkout.worktreeId, true);
          await git(execution.path, ['branch', '-D', checkout.branch]);
        }).catch(() => undefined);
        await run.append(
          { type: 'worker.stopped', payload: { agentId, reason: summary.slice(0, 1024) } },
          'worker',
        );
      }
    },
  };
};

/** Tasks left running by a dead process have no worker any more; they go back to the queue. */
const releaseOrphans = async (run: RunTransaction, execution: Execution): Promise<void> => {
  for (;;) {
    const goal = await loadGoal(run, execution);
    const orphan = goal.tasks.find((task) => task.status === 'running');
    if (orphan === undefined) return;
    await stopTask(run, orphan.id, 'blocked', 'the previous worker is gone');
  }
};

/** Runs the remaining tasks with Droid workers and closes the goal through the final gates. */
export const runTeam = async (
  run: RunTransaction,
  runtime: LaneRuntime,
  workers: number,
  /** Autopilot keeps the run open, because its QA phase still has to pass. */
  options: { readonly completeRun: boolean } = { completeRun: true },
): Promise<UltragoalRunResult> => {
  const execution = await requireExecution(run.project, run.runId);
  await releaseOrphans(run, execution);
  await run.transition('executing');
  const loop = new UltragoalLoop({
    store: goalStore(run.project, run.runId),
    goalId: execution.goalId,
    planCard: execution.planCard,
    bridge: teamBridge(run, runtime, execution),
    finalGates: {
      evaluate: ({ goal }) => runFinalGates(run, runtime, execution, goal),
    },
    maxParallel: workers,
    retryFailed: true,
    retryBlocked: true,
  });
  const result = await reopen(run, () => loop.run(run.signal));
  if (result.status === 'completed' && options.completeRun) await completeRun(run, result.goal);
  return result;
};

export const goalView = (goal: GoalRecord, execution: Execution): Record<string, unknown> => {
  const open = goal.tasks.filter(
    (task) => task.status !== 'completed' && task.status !== 'superseded',
  );
  const running = open.find((task) => task.status === 'running');
  const ready = open.find(
    (task) =>
      task.status !== 'running' &&
      task.dependencies.every(
        (id) => goal.tasks.find((candidate) => candidate.id === id)?.status === 'completed',
      ),
  );
  const next =
    goal.status === 'completed'
      ? `finished; the result is on branch ${execution.branch}`
      : running !== undefined
        ? `work on ${running.id} in the worktree, then run "goal finish --task ${running.id}"`
        : ready !== undefined
          ? `run "goal start --task ${ready.id}"`
          : 'run "goal close"';
  return {
    goalId: goal.goalId,
    runId: goal.runId,
    status: goal.status,
    worktree: execution.path,
    branch: execution.branch,
    tasks: goal.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      attempts: `${String(task.attempts)}/${String(task.maxAttempts)}`,
      dependencies: task.dependencies,
      writePaths: task.writePaths,
      checks: taskChecks(execution, task.id),
    })),
    next,
  };
};
