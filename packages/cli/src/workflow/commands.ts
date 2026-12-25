import {
  NodeInterviewStore,
  NodePlanStore,
  NodeRalplanStore,
  bindHookSession,
  isPortError,
  parentSessionIdSchema,
  runIdSchema,
  type EnginePort,
} from '@droidkit/core';
import { DroidExecEngine } from '@droidkit/droid-adapter';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ZodError } from 'zod';

import { OperatorError, canonicalProject, fail } from '../operator.js';
import type { CliIo } from '../plan-card.js';
import {
  closeGoal,
  createRunGoal,
  finishTask,
  goalView,
  requireExecution,
  runTeam,
  startTask,
  steerGoal,
  stopTask,
} from './execution.js';
import { parseWith, parseWorkflowArgs, readJsonInput, type WorkflowArgs } from './input.js';
import type { LaneRuntime } from './lane.js';
import {
  advanceInterview,
  createRunPlan,
  interviewView,
  planRunId,
  ralplanView,
  recordUserReview,
  reviseRalplanDraft,
  runRalplanLanes,
  startInterview,
  startRalplan,
  type InterviewStep,
} from './planning.js';
import { runAutopilot, runQa } from './quality.js';
import { git, runCodeReview } from './review.js';
import {
  createRun,
  goalStore,
  readCancel,
  readExecution,
  readOwnerSession,
  runDirectory,
  withRun,
} from './run-state.js';

export interface WorkflowDeps {
  /** Tests supply a scripted engine; production starts the installed Droid CLI. */
  readonly engine?: () => EnginePort;
}

type Handler = (
  args: readonly string[],
  deps: WorkflowDeps,
) => Promise<{ readonly value: Record<string, unknown>; readonly exitCode?: number }>;

const LANE_FLAGS = ['--model', '--timeout-minutes', '--droid'] as const;

const integer = (
  value: string | undefined,
  fallback: number,
  max: number,
  flag: string,
): number => {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new OperatorError('invalid-input', `${flag} must be 1-${String(max)}`);
  }
  return parsed;
};

const laneRuntime = (args: WorkflowArgs, deps: WorkflowDeps): LaneRuntime => {
  const model = args.get('--model');
  const command = args.get('--droid');
  return {
    engine: deps.engine?.() ?? new DroidExecEngine(command === undefined ? {} : { command }),
    ...(model === undefined ? {} : { model }),
    timeoutMs: integer(args.get('--timeout-minutes'), 10, 120, '--timeout-minutes') * 60_000,
  };
};

const projectOf = (args: WorkflowArgs): Promise<string> =>
  canonicalProject(args.get('--project') ?? process.cwd());

const runOf = (args: WorkflowArgs): string => parseWith(runIdSchema, args.need('--run'), 'run id');

const inputOf = (args: WorkflowArgs): Promise<unknown> => readJsonInput(args.need('--input'));

/** The hook announces the id; a terminal user without a Droid session still gets a stable owner. */
const sessionOf = (args: WorkflowArgs): string | undefined => {
  const session = args.get('--session');
  return session === undefined
    ? undefined
    : parseWith(parentSessionIdSchema, session, 'session id');
};

const runStart: Handler = async (raw) => {
  const args = parseWorkflowArgs(raw, ['--session']);
  const project = await projectOf(args);
  const session = sessionOf(args);
  const { runId } = await createRun(project, session ?? 'terminal');
  if (session !== undefined) {
    await bindHookSession(project, session, runId, {
      status: 'created',
      pendingTasks: 0,
      cancelled: false,
    });
  }
  return {
    value: {
      runId,
      bound: session !== undefined,
      stateDirectory: runDirectory(project, runId),
      next: 'start an interview with "interview start", or a plan with "plan create"',
    },
  };
};

/** Takes over an interrupted run. A cancelled or completed run is never reopened. */
const runResume: Handler = async (raw) => {
  const args = parseWorkflowArgs(raw, ['--run', '--session'], ['--authorize']);
  const project = await projectOf(args);
  const runId = runOf(args);
  const session = sessionOf(args);
  const { status, execution } = await withRun(project, runId, async (run) => {
    const found = await requireExecution(project, runId).catch((error: unknown) => {
      if (error instanceof OperatorError && error.code === 'blocked') return undefined;
      throw error;
    });
    const before = run.status();
    if ((before === 'blocked' || before === 'failed') && !args.has('--authorize')) {
      throw new OperatorError('blocked', `the run is ${before}; resolve it, then add --authorize`);
    }
    if (found !== undefined) await run.transition('executing', 'resumed');
    else if (before === 'blocked' || before === 'failed') {
      await run.transition('planning', 'resumed');
    }
    if (session !== undefined) {
      await bindHookSession(project, session, runId, {
        status: run.status(),
        pendingTasks: 0,
        cancelled: false,
      });
    }
    return { status: run.status(), execution: found };
  });
  const goal =
    execution === undefined
      ? undefined
      : goalView(await goalStore(project, runId).load(execution.goalId), execution);
  return {
    value: {
      runId,
      status,
      bound: session !== undefined,
      ...(goal === undefined
        ? {
            next: 'continue the interview or plan; their files are in .dk/interviews and .dk/plans',
          }
        : { goal, next: goal['next'] }),
    },
  };
};

const interview =
  (step: InterviewStep | 'start' | 'show'): Handler =>
  async (raw) => {
    const args = parseWorkflowArgs(raw, ['--run', '--interview', '--input', '--question']);
    const project = await projectOf(args);
    const runId = runOf(args);
    const owner = await readOwnerSession(project, runId);
    if (step === 'show') {
      const session = await new NodeInterviewStore(project).load(args.need('--interview'), owner);
      return { value: interviewView(session) };
    }
    const input = step === 'revisit' ? undefined : await inputOf(args);
    const session = await withRun(project, runId, (run) =>
      step === 'start'
        ? startInterview(run, owner, input)
        : advanceInterview(
            run,
            owner,
            args.need('--interview'),
            step,
            input,
            args.get('--question'),
          ),
    );
    return { value: { runId, ...interviewView(session) } };
  };

const planCreate: Handler = async (raw) => {
  const args = parseWorkflowArgs(raw, ['--run', '--plan', '--interview', '--input']);
  const project = await projectOf(args);
  const runId = runOf(args);
  const input = await inputOf(args);
  const owner = await readOwnerSession(project, runId);
  const planId = args.get('--plan');
  const interviewId = args.get('--interview');
  const artifact = await withRun(project, runId, (run) =>
    createRunPlan(run, owner, input, {
      ...(planId === undefined ? {} : { planId }),
      ...(interviewId === undefined ? {} : { interviewId }),
    }),
  );
  return {
    value: {
      runId,
      planId: artifact.plan.planId,
      revision: artifact.plan.revision,
      markdown: artifact.plan.path,
      next: artifact.reviewRequired
        ? 'start the review with "ralplan start"'
        : 'create the goal with "goal create"',
    },
  };
};

const planShow: Handler = async (raw) => {
  const args = parseWorkflowArgs(raw, ['--plan']);
  const document = await new NodePlanStore(await projectOf(args)).loadDocument(args.need('--plan'));
  return {
    value: {
      runId: document.artifact.plan.runId,
      planId: document.artifact.plan.planId,
      revision: document.artifact.plan.revision,
      path: document.artifact.plan.path,
      markdown: document.markdown,
    },
  };
};

const ralplan =
  (step: 'start' | 'review' | 'run' | 'revise' | 'show'): Handler =>
  async (raw, deps) => {
    const args = parseWorkflowArgs(
      raw,
      step === 'start'
        ? ['--plan', '--mode']
        : step === 'review'
          ? ['--plan', '--verdict', '--finding']
          : step === 'run'
            ? ['--plan', ...LANE_FLAGS]
            : step === 'revise'
              ? ['--plan', '--input']
              : ['--plan'],
    );
    const project = await projectOf(args);
    const planId = args.need('--plan');
    if (step === 'show') {
      return { value: ralplanView(await new NodeRalplanStore(project).load(planId)) };
    }
    const runId = await planRunId(project, planId);
    const owner = await readOwnerSession(project, runId);
    const input = step === 'revise' ? await inputOf(args) : undefined;
    const session = await withRun(project, runId, (run) => {
      switch (step) {
        case 'start':
          return startRalplan(run, owner, planId, args.get('--mode'));
        case 'review':
          return recordUserReview(run, planId, args.need('--verdict'), args.get('--finding'));
        case 'run':
          return runRalplanLanes(run, laneRuntime(args, deps), planId);
        case 'revise':
          return reviseRalplanDraft(run, owner, planId, input);
      }
    });
    return {
      value: { runId, ...ralplanView(session) },
      exitCode: session.status === 'blocked' ? 3 : 0,
    };
  };

const goalCreate: Handler = async (raw) => {
  const args = parseWorkflowArgs(raw, ['--plan', '--input']);
  const project = await projectOf(args);
  const planId = args.need('--plan');
  const input = await inputOf(args);
  const { goal, execution } = await withRun(project, await planRunId(project, planId), (run) =>
    createRunGoal(run, planId, input),
  );
  return { value: goalView(goal, execution) };
};

const goal =
  (step: 'show' | 'start' | 'finish' | 'block' | 'fail' | 'steer' | 'close'): Handler =>
  async (raw, deps) => {
    const args = parseWorkflowArgs(
      raw,
      step === 'steer'
        ? ['--run', '--input']
        : step === 'close'
          ? ['--run', ...LANE_FLAGS]
          : step === 'show'
            ? ['--run']
            : step === 'start'
              ? ['--run', '--task']
              : ['--run', '--task', '--summary'],
    );
    const project = await projectOf(args);
    const runId = runOf(args);
    if (step === 'show') {
      const execution = await requireExecution(project, runId);
      return {
        value: goalView(await goalStore(project, runId).load(execution.goalId), execution),
      };
    }
    const input = step === 'steer' ? await inputOf(args) : undefined;
    let failure: string | undefined;
    const next = await withRun(project, runId, async (run) => {
      switch (step) {
        case 'start':
          return startTask(run, args.need('--task'));
        case 'finish': {
          const finished = await finishTask(run, args.need('--task'), args.need('--summary'));
          failure = finished.outcome.failure;
          return finished.goal;
        }
        case 'block':
        case 'fail':
          return stopTask(
            run,
            args.need('--task'),
            step === 'block' ? 'blocked' : 'failed',
            args.need('--summary'),
          );
        case 'steer':
          return steerGoal(run, input);
        case 'close':
          return closeGoal(run, laneRuntime(args, deps));
      }
    });
    return {
      value: {
        ...(failure === undefined ? {} : { checkFailed: failure }),
        ...goalView(next, await requireExecution(project, runId)),
      },
      exitCode: failure === undefined ? 0 : 3,
    };
  };

const teamRun: Handler = async (raw, deps) => {
  const args = parseWorkflowArgs(raw, ['--run', '--workers', ...LANE_FLAGS]);
  const project = await projectOf(args);
  const runId = runOf(args);
  const result = await withRun(project, runId, (run) =>
    runTeam(run, laneRuntime(args, deps), integer(args.get('--workers'), 3, 8, '--workers')),
  );
  return {
    value: {
      result: result.status,
      executedTasks: result.executedTaskIds,
      ...goalView(result.goal, await requireExecution(project, runId)),
    },
    exitCode: result.status === 'completed' ? 0 : 3,
  };
};

const ultraQa: Handler = async (raw, deps) => {
  const args = parseWorkflowArgs(raw, ['--run', '--input', ...LANE_FLAGS], ['--repair']);
  const project = await projectOf(args);
  const input = await inputOf(args);
  const result = await withRun(project, runOf(args), (run) =>
    runQa(run, input, args.has('--repair') ? laneRuntime(args, deps) : undefined),
  );
  return {
    value: {
      status: result.status,
      reason: result.reason,
      cycles: result.cycles.length,
      failures: result.failures,
      flaky: result.flakyValidatorIds,
      missingScenarios: result.coverage.missing,
    },
    exitCode: result.status === 'passed' ? 0 : 3,
  };
};

/** Reviews a commit range. It works on any repository and stores nothing. */
const codeReview: Handler = async (raw, deps) => {
  const args = parseWorkflowArgs(raw, ['--base', '--head', '--objective', ...LANE_FLAGS]);
  const project = await projectOf(args);
  const commit = async (ref: string): Promise<string> => {
    if (ref.startsWith('-')) throw new OperatorError('invalid-input', 'a ref cannot start with -');
    return (await git(project, ['rev-parse', '--verify', `${ref}^{commit}`])).trim();
  };
  const head = await commit(args.get('--head') ?? 'HEAD');
  const base = (await git(project, ['merge-base', await commit(args.need('--base')), head])).trim();
  if (head !== (await commit('HEAD'))) {
    throw new OperatorError('blocked', 'check out the reviewed head; reviewers read the files');
  }
  const directory = await mkdtemp(path.join(tmpdir(), 'dk-review-'));
  const controller = new AbortController();
  const interrupt = (): void => {
    controller.abort();
  };
  process.once('SIGINT', interrupt);
  try {
    const review = await runCodeReview({
      runtime: laneRuntime(args, deps),
      worktree: project,
      base,
      result: head,
      objective: args.get('--objective') ?? 'No objective was given. Judge the change on its own.',
      author: { identity: 'change-author' },
      directory,
      signal: controller.signal,
    });
    return {
      value: {
        status: review.status,
        recommendation: review.recommendation,
        architecture: review.architecture.status,
        base,
        head,
        diffSha256: review.source.sha256,
        findings: review.findings,
      },
      exitCode: review.status === 'approved' ? 0 : 3,
    };
  } finally {
    process.off('SIGINT', interrupt);
    await rm(directory, { recursive: true, force: true });
  }
};

const autopilotRun: Handler = async (raw, deps) => {
  const args = parseWorkflowArgs(raw, [
    '--run',
    '--interview',
    '--checks',
    '--workers',
    ...LANE_FLAGS,
  ]);
  const project = await projectOf(args);
  const runId = runOf(args);
  const checks = await readJsonInput(args.need('--checks'));
  const result = await withRun(project, runId, (run) =>
    runAutopilot(run, laneRuntime(args, deps), {
      interviewId: args.need('--interview'),
      checks,
      workers: integer(args.get('--workers'), 2, 8, '--workers'),
    }),
  );
  const execution = await readExecution(project, runId);
  return {
    value: {
      runId,
      status: result.status,
      phases: result.phases.map((entry) => entry.phase),
      blockers: result.blockers,
      ...(result.qa === undefined ? {} : { qa: result.qa.summary }),
      ...(execution === undefined
        ? {}
        : { goal: goalView(await goalStore(project, runId).load(execution.goalId), execution) }),
    },
    exitCode: result.status === 'completed' ? 0 : 3,
  };
};

const HANDLERS: Readonly<Record<string, Handler>> = {
  'run start': runStart,
  'run resume': runResume,
  'interview start': interview('start'),
  'interview answer': interview('answer'),
  'interview revisit': interview('revisit'),
  'interview cap': interview('cap'),
  'interview finalize': interview('finalize'),
  'interview show': interview('show'),
  'plan create': planCreate,
  'plan show': planShow,
  'ralplan start': ralplan('start'),
  'ralplan review': ralplan('review'),
  'ralplan run': ralplan('run'),
  'ralplan revise': ralplan('revise'),
  'ralplan show': ralplan('show'),
  'goal create': goalCreate,
  'goal show': goal('show'),
  'goal start': goal('start'),
  'goal finish': goal('finish'),
  'goal block': goal('block'),
  'goal fail': goal('fail'),
  'goal steer': goal('steer'),
  'goal close': goal('close'),
  'team run': teamRun,
  'ultraqa run': ultraQa,
  'code-review run': codeReview,
  'autopilot run': autopilotRun,
};

/** `plan` and `goal` also have read-only subcommands elsewhere, so they may fall through. */
const WORKFLOW_ONLY_GROUPS = new Set([
  'run',
  'interview',
  'ralplan',
  'team',
  'ultraqa',
  'code-review',
  'autopilot',
]);

const INPUT_CODES = new Set(['invalid-input', 'interview-invalid', 'branch-invalid']);

/** Keeps the domain message: the caller is often a model that must correct its next command. */
const toOperatorError = (error: unknown): OperatorError => {
  if (error instanceof OperatorError) return error;
  if (error instanceof ZodError) {
    return new OperatorError('invalid-input', error.issues[0]?.message ?? 'invalid input');
  }
  if (!(error instanceof Error)) return new OperatorError('io', 'unexpected failure');
  // A phase wrapper hides the reason the user needs; report the deepest known cause.
  if (error.cause instanceof OperatorError) return error.cause;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : 'io';
  const blockers =
    'blockers' in error && Array.isArray(error.blockers) ? error.blockers.map(String) : [];
  const detail =
    isPortError(error) || !(error.cause instanceof Error) ? '' : `: ${error.cause.message}`;
  const mapped =
    code === 'aborted'
      ? 'cancelled'
      : code === 'io'
        ? 'io'
        : code === 'state-invalid'
          ? 'state-invalid'
          : INPUT_CODES.has(code)
            ? 'invalid-input'
            : 'blocked';
  return new OperatorError(
    mapped,
    `${error.message}${detail}`,
    blockers.length > 0 ? { candidates: blockers } : {},
  );
};

/** Workflow commands always print JSON, because skills are their main caller. */
export const workflowCommand = async (
  argv: readonly string[],
  io: CliIo,
  deps: WorkflowDeps = {},
): Promise<number | undefined> => {
  const group = argv[0] === 'ultragoal' ? 'goal' : argv[0];
  const name = `${group ?? ''} ${argv[1] ?? ''}`;
  const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined;
  if (handler === undefined) {
    if (group === undefined || !WORKFLOW_ONLY_GROUPS.has(group)) return undefined;
    const actions = Object.keys(HANDLERS)
      .filter((key) => key.startsWith(`${group} `))
      .map((key) => key.slice(group.length + 1));
    return fail(
      io,
      true,
      group,
      new OperatorError('invalid-input', `expected one of: ${actions.join(', ')}`),
    );
  }
  const rest = argv.slice(2);
  try {
    const { value, exitCode } = await handler(rest, deps);
    io.writeOut(`${JSON.stringify(value, null, 2)}\n`);
    return exitCode ?? 0;
  } catch (error) {
    const failure = toOperatorError(error);
    const runFlag = rest[rest.indexOf('--run') + 1];
    if (failure.code !== 'cancelled' && runFlag !== undefined && rest.includes('--run')) {
      const projectFlag = rest.includes('--project')
        ? rest[rest.indexOf('--project') + 1]
        : process.cwd();
      const cancelled = await readCancel(projectFlag ?? process.cwd(), runFlag).catch(
        () => undefined,
      );
      if (cancelled !== undefined) {
        return fail(io, true, name, new OperatorError('cancelled', 'the run was cancelled'));
      }
    }
    return fail(io, true, name, failure);
  }
};
