import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  Autopilot,
  AutopilotError,
  EvidenceRegistry,
  NodeEvidenceFs,
  NodeGoalStore,
  NodeInterviewStore,
  NodePlanCardStore,
  NodePlanStore,
  NodeRalplanStore,
  UltragoalLoop,
  createInterview,
  createPlan,
  finalizeInterview,
  recordInterviewAnswer,
  type AutopilotInterviewHandoff,
  type AutopilotInterviewInput,
  type AutopilotPlanHandoff,
  type AutopilotPlanInput,
  type AutopilotQaInput,
  type AutopilotQaVerdict,
  type AutopilotRequest,
  type EvidenceSource,
  type GoalFinalGateEvidence,
  type GoalRecord,
  type PlanCard,
  type PlanDraft,
  type Reviewer,
  type RalplanSession,
  type UltragoalRunResult,
} from '../../src/index.js';
import { FakeGoalFinalGates, FakeTeamBridge } from '../../src/testing/index.js';

const RUN_ID = '99999999-9999-4999-8999-999999999999';
const PARENT = 'parent-autopilot-session';
const INTERVIEW_ID = '11111111-1111-4111-8111-111111111111';
const PLAN_ID = 'p-33333333-3333-4333-8333-333333333333';
const PLAN_TWO = 'p-44444444-4444-4444-8444-444444444444';
const GOAL_ID = 'g-55555555-5555-4555-8555-555555555555';
const GOAL_TWO = 'g-77777777-7777-4777-8777-777777777777';
const SESSION_ID = '66666666-6666-4666-8666-666666666666';
const BASE_TIME = Date.UTC(2026, 6, 2, 10, 0, 0);
const DEFAULT_BRIEF = 'Make the bounded workflow observable without changing user source.';
const SOURCE: EvidenceSource = { revision: 1, lastEventHash: 'a'.repeat(64) };
const LEADER: Reviewer = { identity: 'leader-autopilot', sessionId: 'sess-leader-autopilot' };
const PLANNER: Reviewer = { identity: 'planner-autopilot', sessionId: 'sess-planner-autopilot' };
const ARCHITECT: Reviewer = {
  identity: 'architect-autopilot',
  sessionId: 'sess-architect-autopilot',
};
const CRITIC: Reviewer = { identity: 'critic-autopilot', sessionId: 'sess-critic-autopilot' };
const REVIEWER: Reviewer = { identity: 'reviewer-autopilot', sessionId: 'sess-reviewer-autopilot' };
const ARCHITECT_REVIEWER: Reviewer = {
  identity: 'architect-reviewer-autopilot',
  sessionId: 'sess-architect-reviewer-autopilot',
};

const at = (seconds = 0): Date => new Date(BASE_TIME + seconds * 1000);

const expandedReview = {
  preMortem: [
    { scenario: 'The plan skips independent review.', mitigation: 'Require the approved card.' },
    { scenario: 'QA blocks a completed goal.', mitigation: 'Report the goal and QA separately.' },
    {
      scenario: 'A replan repeats the same artifact.',
      mitigation: 'Stop with a no-progress blocker.',
    },
  ],
  architecture: 'Keep interview, plan, execution and QA as strictly ordered handoffs.',
  observability: 'Return phase history and the persisted goal revision.',
  testMatrix: [
    { level: 'unit', check: 'Reject a plan that does not bind the spec.' },
    { level: 'integration', check: 'Complete through QA with real artifacts.' },
  ],
};

let root: string;

const finalizedInterview = async (
  interviewId = INTERVIEW_ID,
  brief = DEFAULT_BRIEF,
): Promise<AutopilotInterviewHandoff> => {
  let session = createInterview(
    {
      parentSessionId: PARENT,
      projectRoot: root,
      profile: 'quick',
      brief,
      repoFacts: ['The repository uses strict TypeScript and pnpm.'],
    },
    at(0),
    () => interviewId,
  );
  let tick = 1;
  while (session.status === 'asking' && tick <= 30) {
    const questionId = session.pendingQuestionId;
    if (questionId === undefined) throw new Error('expected an interview question');
    const question = session.questions.find((candidate) => candidate.id === questionId);
    if (question === undefined) throw new Error('expected the pending question');
    session = recordInterviewAnswer(
      {
        parentSessionId: PARENT,
        questionId,
        answer: `Answer for ${question.dimension}.`,
        clarityUpdates: [{ dimension: question.dimension, clarity: 0.95 }],
      },
      session,
      at(tick),
    );
    tick += 1;
  }
  if (session.status !== 'ready') throw new Error('interview did not become ready');
  const finalized = finalizeInterview(
    {
      parentSessionId: PARENT,
      acceptanceCriteria: ['The artifact chain is complete.', 'No source file changes.'],
      nonGoals: ['Do not publish or push.'],
      assumptions: ['The repository facts are current.'],
      decisions: [{ decision: 'scope confirmed', rationale: 'The workflow is bounded.' }],
    },
    session,
    at(60),
  );
  const store = new NodeInterviewStore(root);
  await store.writeSpec(finalized.session, finalized.markdown);
  await store.save(finalized.session);
  return { session: finalized.session, markdown: finalized.markdown };
};

const planDraft = (interview: AutopilotInterviewHandoff, title: string): PlanDraft => ({
  mode: 'review',
  title,
  summary: 'Carry the approved planning artifact through execution and QA.',
  affectedPaths: [{ path: 'src', change: 'Keep the workflow bounded.' }],
  dependencyOrder: ['interview', 'ralplan', 'ultragoal', 'qa'],
  acceptanceCriteria: [
    {
      criterion: 'Execution starts only after independent review.',
      verification: 'Run the autopilot test suite',
      kind: 'test',
    },
  ],
  failureAndRollback: 'A failed phase leaves the previous artifacts intact.',
  risks: [
    {
      risk: 'A phase is skipped.',
      mitigation: 'Validate every handoff against the prior artifact.',
    },
  ],
  complexity: 'medium',
  nonGoals: ['Do not create a release or push.'],
  assumptions: ['The parent session owns the workflow.'],
  sourceInterview: {
    interviewId: interview.session.interviewId,
    parentSessionId: PARENT,
    specSha256: interview.session.spec?.sha256 ?? '0'.repeat(64),
  },
});

const createPlanFixture = async (
  interview: AutopilotInterviewHandoff,
  options: {
    readonly planId?: string;
    readonly sessionId?: string;
    readonly approved?: boolean;
    readonly title?: string;
  } = {},
): Promise<AutopilotPlanHandoff> => {
  const planId = options.planId ?? PLAN_ID;
  const created = createPlan(
    {
      runId: RUN_ID,
      projectRoot: root,
      planId,
      draft: planDraft(interview, options.title ?? 'Ship the bounded autopilot chain'),
    },
    at(100),
  );
  await new NodePlanStore(root).save(created.artifact, created.markdown);
  if (options.approved === false) {
    const card = await new NodePlanCardStore(root).build(planId, {
      branchPolicy: { baseBranch: 'main' },
    });
    return { artifact: created.artifact, markdown: created.markdown, card };
  }
  let receipt = 0;
  const ralplan = new NodeRalplanStore(root, {
    newSessionId: () => options.sessionId ?? SESSION_ID,
    newReceiptId: () => `rvp-autopilot-${String(receipt++)}`,
  });
  let session: RalplanSession = await ralplan.start(
    planId,
    {
      parentSessionId: PARENT,
      mode: 'deliberate',
      reviewers: { planner: PLANNER, architect: ARCHITECT, critic: CRITIC },
    },
    at(110),
  );
  const review = async (role: 'architect' | 'critic', reviewer: Reviewer): Promise<void> => {
    const result = await ralplan.recordReview(
      planId,
      {
        iteration: session.currentIteration,
        planRevision: session.plan.plan.revision,
        planSha256: session.plan.plan.sha256,
        role,
        verdict: 'approve',
        reviewer,
        findings: [],
        deliberateReview: expandedReview,
      },
      at(120),
    );
    session = result.session;
  };
  await review('architect', ARCHITECT);
  await review('critic', CRITIC);
  if (session.status !== 'approved') throw new Error('ralplan did not approve the plan');
  const card = await new NodePlanCardStore(root).build(planId, {
    branchPolicy: { baseBranch: 'main' },
  });
  return { artifact: created.artifact, markdown: created.markdown, card };
};

const evidenceTime = (tick: number): { startedAt: string; endedAt: string } => ({
  startedAt: at(200 + tick * 2).toISOString(),
  endedAt: at(201 + tick * 2).toISOString(),
});

const recordEvidence = async (
  registry: EvidenceRegistry,
  card: PlanCard,
  evidenceId: string,
  options: { readonly taskId?: string; readonly tick: number },
): Promise<void> => {
  const time = evidenceTime(options.tick);
  await registry.recordEvidence({
    evidence: {
      schemaVersion: 1,
      evidenceId,
      runId: card.plan.runId,
      planRevision: card.plan.revision,
      ...(options.taskId === undefined ? {} : { taskId: options.taskId }),
      repoBase: 'b'.repeat(40),
      argv: ['pnpm', 'exec', 'vitest', 'run'],
      cwd: 'packages/core',
      startedAt: time.startedAt,
      endedAt: time.endedAt,
      exitCode: 0,
      status: 'pass',
      artifacts: [],
    },
    source: SOURCE,
    validator: { identity: 'validator-autopilot' },
  });
};

const recordReview = async (
  registry: EvidenceRegistry,
  evidenceId: string,
  role: 'reviewer' | 'architecture-reviewer',
  reviewer: Reviewer,
): Promise<void> => {
  const record = await registry.readRecord(evidenceId, SOURCE);
  await registry.recordReview({
    record,
    role,
    verdict: 'approve',
    reviewer,
    author: LEADER,
  });
};

const finalEvidence = async (
  registry: EvidenceRegistry,
  card: PlanCard,
  prefix = 'ev-autopilot',
): Promise<GoalFinalGateEvidence> => {
  const cleanupEvidenceId = `${prefix}-cleanup`;
  const postCleanupVerificationEvidenceId = `${prefix}-post-clean`;
  const finalVerificationEvidenceId = `${prefix}-final`;
  const codeReviewEvidenceId = `${prefix}-review`;
  await recordEvidence(registry, card, cleanupEvidenceId, { tick: 30 });
  await recordEvidence(registry, card, postCleanupVerificationEvidenceId, { tick: 31 });
  await recordEvidence(registry, card, finalVerificationEvidenceId, { tick: 32 });
  await recordEvidence(registry, card, codeReviewEvidenceId, { tick: 33 });
  await recordReview(registry, codeReviewEvidenceId, 'reviewer', REVIEWER);
  await recordReview(registry, codeReviewEvidenceId, 'architecture-reviewer', ARCHITECT_REVIEWER);
  return {
    cleanupEvidenceId,
    postCleanupVerificationEvidenceId,
    finalVerificationEvidenceId,
    codeReviewEvidenceId,
    architectureInvariants: [
      {
        invariant: 'Autopilot orders the mandatory phases and gates completion.',
        source: 'docs/ARCHITECTURE.md',
        implementationEvidenceId: finalVerificationEvidenceId,
        testEvidenceId: postCleanupVerificationEvidenceId,
        reviewEvidenceId: codeReviewEvidenceId,
      },
    ],
  };
};

const task = (): unknown => ({
  id: 'g001-autopilot',
  title: 'Autopilot story',
  objective: 'Complete the bounded autopilot story.',
  role: 'executor',
  dependencies: [],
  writePaths: ['src'],
  acceptanceCriteria: ['The story passes.'],
  priority: 1,
  maxAttempts: 3,
});

const createGoalStore = (
  card: PlanCard,
): { readonly registry: EvidenceRegistry; readonly store: NodeGoalStore } => {
  const registry = new EvidenceRegistry({
    root: path.join(root, '.omd', 'runs', card.plan.runId),
    artifactRoot: root,
    fs: new NodeEvidenceFs(),
    clock: { now: () => at(200) },
  });
  const store = new NodeGoalStore(root, {
    evidence: registry,
    clock: { now: () => at(300) },
  });
  return { registry, store };
};

interface ExecutionFixture {
  readonly store: NodeGoalStore;
  readonly registry: EvidenceRegistry;
  readonly result: UltragoalRunResult;
}

interface CompletedExecutionOptions {
  readonly goalId?: string;
  readonly evidencePrefix?: string;
  readonly store?: NodeGoalStore;
  readonly registry?: EvidenceRegistry;
}

const completedExecution = async (
  card: PlanCard,
  options: CompletedExecutionOptions = {},
): Promise<ExecutionFixture> => {
  const fixture =
    options.store === undefined || options.registry === undefined
      ? createGoalStore(card)
      : { store: options.store, registry: options.registry };
  const { registry, store } = fixture;
  const goalId = options.goalId ?? GOAL_ID;
  const prefix = options.evidencePrefix ?? 'ev-autopilot';
  await store.create({
    goalId,
    runId: card.plan.runId,
    title: 'Autopilot execution',
    objective: 'Run the goal and close only through strict gates.',
    planCard: card,
    createdBy: LEADER,
    evidenceSource: SOURCE,
    tasks: [task()],
  });
  const bridge = new FakeTeamBridge(async ({ task: work }) => {
    const evidenceId = `${prefix}-task`;
    await recordEvidence(registry, card, evidenceId, { taskId: work.id, tick: 1 });
    return { status: 'completed', evidenceIds: [evidenceId], summary: 'completed' };
  });
  const gates = new FakeGoalFinalGates(() => finalEvidence(registry, card, prefix));
  const loop = new UltragoalLoop({
    store,
    goalId,
    bridge,
    finalGates: gates,
    planCard: card,
  });
  return { store, registry, result: await loop.run() };
};

interface ActiveExecutionFixture {
  readonly store: NodeGoalStore;
  readonly goal: GoalRecord;
}

const activeExecution = async (card: PlanCard): Promise<ActiveExecutionFixture> => {
  const { store } = createGoalStore(card);
  const goal = await store.create({
    goalId: GOAL_ID,
    runId: card.plan.runId,
    title: 'Autopilot active execution',
    objective: 'Stop before completion.',
    planCard: card,
    createdBy: LEADER,
    evidenceSource: SOURCE,
    tasks: [task()],
  });
  return { store, goal };
};

const passedQa = (goal: GoalRecord, card: PlanCard): AutopilotQaVerdict => ({
  status: 'passed',
  goalId: goal.goalId,
  planRevision: card.plan.revision,
  planSha256: card.plan.sha256,
  cardSha256: card.cardSha256,
  evidenceIds: ['ev-autopilot-qa'],
  summary: 'QA passed with evidence.',
});

const replanQa = (
  goal: GoalRecord,
  card: PlanCard,
  scope: 'interview' | 'plan',
): AutopilotQaVerdict => ({
  ...passedQa(goal, card),
  status: 'replan',
  replanScope: scope,
  summary: 'QA found a problem and returns the plan for revision.',
});

const request = (): AutopilotRequest => ({
  runId: RUN_ID,
  parentSessionId: PARENT,
  projectRoot: root,
  brief: DEFAULT_BRIEF,
  profile: 'quick',
  repoFacts: ['The repository uses pnpm.'],
});

const expectAutopilotError = async (action: () => Promise<unknown>): Promise<AutopilotError> => {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AutopilotError);
    return error as AutopilotError;
  }
  throw new Error('expected an AutopilotError');
};

const unexpected = (): Promise<never> => Promise.reject(new Error('this phase must not run'));

const resolved = <T>(value: T): Promise<T> => Promise.resolve(value);

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'omd-autopilot-'));
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, 'src', 'app.ts'), 'export const app = true;\n');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('autopilot phase orchestration', () => {
  it('runs spec, independent review, execution and QA in order and completes', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const execution = await completedExecution(plan.card);
    const calls: string[] = [];
    const runner = new Autopilot({
      request: request(),
      goalStore: execution.store,
      phases: {
        interview: {
          run: (input: AutopilotInterviewInput) => {
            calls.push(`interview:${String(input.cycle)}`);
            return resolved(interview);
          },
        },
        plan: {
          run: (input: AutopilotPlanInput) => {
            calls.push(`plan:${String(input.cycle)}`);
            return resolved(plan);
          },
        },
        execute: {
          run: () => {
            calls.push('execute');
            return resolved(execution.result);
          },
        },
        qa: {
          run: (input: AutopilotQaInput) => {
            calls.push('qa');
            expect(input.execution.goal.status).toBe('completed');
            return resolved(passedQa(input.execution.goal, plan.card));
          },
        },
      },
    });
    const result = await runner.run();

    expect(result.status).toBe('completed');
    expect(result.cycles).toBe(1);
    expect(result.replans).toBe(0);
    expect(result.phases.map((phase) => phase.phase)).toEqual([
      'interview',
      'plan',
      'execute',
      'qa',
    ]);
    expect(calls).toEqual(['interview:1', 'plan:1', 'execute', 'qa']);
    expect(result.interview?.session.spec?.sha256).toBe(interview.session.spec?.sha256);
    expect(result.plan?.card.cardSha256).toBe(plan.card.cardSha256);
    expect(result.execution?.goal.goalId).toBe(GOAL_ID);
    expect(result.execution?.goal.status).toBe('completed');
    expect(result.qa?.evidenceIds).toEqual(['ev-autopilot-qa']);
    expect(result.blockers).toEqual([]);
  });

  it('rejects an interview handoff with a different brief before plan', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const wrong: AutopilotInterviewHandoff = {
      ...interview,
      session: { ...interview.session, brief: 'A different mission.' },
    };
    let planCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: createGoalStore(plan.card).store,
      phases: {
        interview: { run: () => resolved(wrong) },
        plan: {
          run: () => {
            planCalls += 1;
            return resolved(plan);
          },
        },
        execute: { run: unexpected },
        qa: { run: unexpected },
      },
    });
    const error = await expectAutopilotError(() => runner.run());

    expect(error.code).toBe('prerequisite');
    expect(planCalls).toBe(0);
  });

  it('wraps a phase failure without putting its message in the public error', async () => {
    const failure = new Error('raw phase failure');
    const runner = new Autopilot({
      request: request(),
      goalStore: {} as never,
      phases: {
        interview: { run: () => Promise.reject(failure) },
        plan: { run: unexpected },
        execute: { run: unexpected },
        qa: { run: unexpected },
      },
    });
    const error = await expectAutopilotError(() => runner.run());

    expect(error.code).toBe('phase-failed');
    expect(error.cause).toBe(failure);
    expect(error.message).not.toContain('raw phase failure');
  });

  it('aborts an in-flight phase and releases the active slot', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const execution = await completedExecution(plan.card);
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let releaseGate: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let interviewCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: execution.store,
      phases: {
        interview: {
          run: () => {
            interviewCalls += 1;
            markStarted?.();
            return gate.then(() => interview);
          },
        },
        plan: { run: () => resolved(plan) },
        execute: { run: () => resolved(execution.result) },
        qa: {
          run: (input: AutopilotQaInput) => resolved(passedQa(input.execution.goal, plan.card)),
        },
      },
    });
    const controller = new AbortController();
    const running = runner.run(controller.signal);
    await started;
    controller.abort();
    releaseGate?.();
    const error = await expectAutopilotError(() => running);

    expect(error.code).toBe('aborted');
    expect(interviewCalls).toBe(1);
    await expect(runner.run()).resolves.toMatchObject({ status: 'completed' });
  });

  it('rejects an interview handoff from another parent before plan', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const wrong: AutopilotInterviewHandoff = {
      ...interview,
      session: { ...interview.session, parentSessionId: 'other-parent' },
    };
    let planCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: createGoalStore(plan.card).store,
      phases: {
        interview: { run: () => resolved(wrong) },
        plan: {
          run: () => {
            planCalls += 1;
            return resolved(plan);
          },
        },
        execute: { run: unexpected },
        qa: { run: unexpected },
      },
    });
    const error = await expectAutopilotError(() => runner.run());

    expect(error.code).toBe('prerequisite');
    expect(planCalls).toBe(0);
  });

  it('rejects a plan that does not bind the current spec', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const wrongPlan: AutopilotPlanHandoff = {
      ...plan,
      artifact: {
        ...plan.artifact,
        sourceInterview: {
          interviewId: interview.session.interviewId,
          parentSessionId: PARENT,
          specSha256: '0'.repeat(64),
        },
      },
    };
    let executeCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: createGoalStore(plan.card).store,
      phases: {
        interview: { run: () => resolved(interview) },
        plan: { run: () => resolved(wrongPlan) },
        execute: {
          run: () => {
            executeCalls += 1;
            return unexpected();
          },
        },
        qa: { run: unexpected },
      },
    });
    const error = await expectAutopilotError(() => runner.run());

    expect(error.code).toBe('prerequisite');
    expect(executeCalls).toBe(0);
  });

  it('rejects a plan without an approved independent review', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview, { approved: false });
    const runner = new Autopilot({
      request: request(),
      goalStore: createGoalStore(plan.card).store,
      phases: {
        interview: { run: () => resolved(interview) },
        plan: { run: () => resolved(plan) },
        execute: { run: unexpected },
        qa: { run: unexpected },
      },
    });
    const error = await expectAutopilotError(() => runner.run());

    expect(plan.card.review.state).toBe('missing');
    expect(error.code).toBe('prerequisite');
  });

  it('rejects an execution result whose goal is not persisted', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const execution = await completedExecution(plan.card);
    let qaCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: execution.store,
      phases: {
        interview: { run: () => resolved(interview) },
        plan: { run: () => resolved(plan) },
        execute: {
          run: () =>
            resolved({
              ...execution.result,
              goal: { ...execution.result.goal, goalId: 'g-88888888-8888-4888-8888-888888888888' },
            }),
        },
        qa: {
          run: () => {
            qaCalls += 1;
            return resolved(passedQa(execution.result.goal, plan.card));
          },
        },
      },
    });
    const error = await expectAutopilotError(() => runner.run());

    expect(error.code).toBe('prerequisite');
    expect(qaCalls).toBe(0);
  });

  it('returns blocked from an open execution goal without running QA', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const active = await activeExecution(plan.card);
    let qaCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: active.store,
      phases: {
        interview: { run: () => resolved(interview) },
        plan: { run: () => resolved(plan) },
        execute: {
          run: () =>
            resolved({
              goal: active.goal,
              status: 'blocked',
              executedTaskIds: [],
              remainingTaskIds: ['g001-autopilot'],
            }),
        },
        qa: {
          run: () => {
            qaCalls += 1;
            return resolved(passedQa(active.goal, plan.card));
          },
        },
      },
    });
    const result = await runner.run();

    expect(result.status).toBe('blocked');
    expect(result.phases.map((phase) => phase.phase)).toEqual(['interview', 'plan', 'execute']);
    expect(result.qa).toBeUndefined();
    expect(qaCalls).toBe(0);
    expect(result.blockers[0]).toContain('blocked');
  });

  it('rejects a QA verdict bound to a different plan', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const execution = await completedExecution(plan.card);
    const runner = new Autopilot({
      request: request(),
      goalStore: execution.store,
      phases: {
        interview: { run: () => resolved(interview) },
        plan: { run: () => resolved(plan) },
        execute: { run: () => resolved(execution.result) },
        qa: {
          run: () =>
            resolved(
              passedQa(execution.result.goal, {
                ...plan.card,
                plan: { ...plan.card.plan, sha256: '0'.repeat(64) },
              }),
            ),
        },
      },
    });
    const error = await expectAutopilotError(() => runner.run());

    expect(error.code).toBe('prerequisite');
  });

  it('rejects a passing QA verdict without evidence', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const execution = await completedExecution(plan.card);
    const runner = new Autopilot({
      request: request(),
      goalStore: execution.store,
      phases: {
        interview: { run: () => resolved(interview) },
        plan: { run: () => resolved(plan) },
        execute: { run: () => resolved(execution.result) },
        qa: {
          run: () => resolved({ ...passedQa(execution.result.goal, plan.card), evidenceIds: [] }),
        },
      },
    });
    const error = await expectAutopilotError(() => runner.run());

    expect(error.code).toBe('prerequisite');
  });

  it('re-enters planning and stops when the replan repeats the same plan', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const execution = await completedExecution(plan.card);
    let planCalls = 0;
    let executeCalls = 0;
    let qaCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: execution.store,
      maxReplans: 2,
      phases: {
        interview: { run: () => resolved(interview) },
        plan: {
          run: (input: AutopilotPlanInput) => {
            planCalls += 1;
            if (planCalls === 2) expect(input.feedback?.scope).toBe('plan');
            return resolved(plan);
          },
        },
        execute: {
          run: () => {
            executeCalls += 1;
            return resolved(execution.result);
          },
        },
        qa: {
          run: (input: AutopilotQaInput) => {
            qaCalls += 1;
            return resolved(replanQa(input.execution.goal, plan.card, 'plan'));
          },
        },
      },
    });
    const result = await runner.run();

    expect(result.status).toBe('blocked');
    expect(result.cycles).toBe(2);
    expect(result.replans).toBe(1);
    expect(planCalls).toBe(2);
    expect(executeCalls).toBe(1);
    expect(qaCalls).toBe(1);
    expect(result.phases.map((phase) => phase.phase)).toEqual([
      'interview',
      'plan',
      'execute',
      'qa',
      'plan',
    ]);
    expect(result.blockers[0]).toContain('plan bytes');
  });

  it('revises the plan and completes a bounded second cycle after QA replans', async () => {
    const interview = await finalizedInterview();
    const firstPlan = await createPlanFixture(interview, { title: 'First bounded plan' });
    const secondPlan = await createPlanFixture(interview, {
      planId: PLAN_TWO,
      title: 'Second bounded plan',
    });
    const firstExecution = await completedExecution(firstPlan.card);
    const secondExecution = await completedExecution(secondPlan.card, {
      goalId: GOAL_TWO,
      evidencePrefix: 'ev-autopilot-two',
      store: firstExecution.store,
      registry: firstExecution.registry,
    });
    let planCalls = 0;
    let executeCalls = 0;
    let qaCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: firstExecution.store,
      phases: {
        interview: { run: () => resolved(interview) },
        plan: {
          run: (input: AutopilotPlanInput) => {
            planCalls += 1;
            if (planCalls === 2) {
              expect(input.cycle).toBe(2);
              expect(input.feedback?.scope).toBe('plan');
              return resolved(secondPlan);
            }
            return resolved(firstPlan);
          },
        },
        execute: {
          run: (input) => {
            executeCalls += 1;
            if (executeCalls === 2) {
              expect(input.plan.card.cardSha256).toBe(secondPlan.card.cardSha256);
              return resolved(secondExecution.result);
            }
            return resolved(firstExecution.result);
          },
        },
        qa: {
          run: (input: AutopilotQaInput) => {
            qaCalls += 1;
            if (qaCalls === 1)
              return resolved(replanQa(input.execution.goal, input.plan.card, 'plan'));
            return resolved(passedQa(input.execution.goal, input.plan.card));
          },
        },
      },
    });
    const result = await runner.run();

    expect(result.status).toBe('completed');
    expect(result.cycles).toBe(2);
    expect(result.replans).toBe(1);
    expect(planCalls).toBe(2);
    expect(executeCalls).toBe(2);
    expect(qaCalls).toBe(2);
    expect(result.phases.map((phase) => phase.phase)).toEqual([
      'interview',
      'plan',
      'execute',
      'qa',
      'plan',
      'execute',
      'qa',
    ]);
    expect(result.plan?.card.cardSha256).toBe(secondPlan.card.cardSha256);
    expect(result.execution?.goal.goalId).toBe(GOAL_TWO);
    expect(result.blockers).toEqual([]);
  });

  it('re-enters the interview and stops when the replan repeats the same spec', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const execution = await completedExecution(plan.card);
    let interviewCalls = 0;
    let planCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: execution.store,
      phases: {
        interview: {
          run: () => {
            interviewCalls += 1;
            return resolved(interview);
          },
        },
        plan: {
          run: () => {
            planCalls += 1;
            return resolved(plan);
          },
        },
        execute: { run: () => resolved(execution.result) },
        qa: {
          run: (input: AutopilotQaInput) =>
            resolved(replanQa(input.execution.goal, plan.card, 'interview')),
        },
      },
    });
    const result = await runner.run();

    expect(result.status).toBe('blocked');
    expect(result.replans).toBe(1);
    expect(interviewCalls).toBe(2);
    expect(planCalls).toBe(1);
    expect(result.phases.map((phase) => phase.phase)).toEqual([
      'interview',
      'plan',
      'execute',
      'qa',
      'interview',
    ]);
    expect(result.blockers[0]).toContain('interview spec');
  });

  it('stops a replan loop at the configured budget without dispatching again', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const execution = await completedExecution(plan.card);
    let planCalls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: execution.store,
      maxReplans: 0,
      phases: {
        interview: { run: () => resolved(interview) },
        plan: {
          run: () => {
            planCalls += 1;
            return resolved(plan);
          },
        },
        execute: { run: () => resolved(execution.result) },
        qa: {
          run: (input: AutopilotQaInput) =>
            resolved(replanQa(input.execution.goal, plan.card, 'plan')),
        },
      },
    });
    const result = await runner.run();

    expect(result.status).toBe('blocked');
    expect(result.replans).toBe(0);
    expect(result.cycles).toBe(1);
    expect(planCalls).toBe(1);
    expect(result.phases).toHaveLength(4);
    expect(result.blockers[0]).toContain('replan budget');
  });

  it('serializes one active run and rejects a concurrent call', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    const execution = await completedExecution(plan.card);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runner = new Autopilot({
      request: request(),
      goalStore: execution.store,
      phases: {
        interview: {
          run: async () => {
            await gate;
            return interview;
          },
        },
        plan: { run: () => resolved(plan) },
        execute: { run: () => resolved(execution.result) },
        qa: {
          run: (input: AutopilotQaInput) => resolved(passedQa(input.execution.goal, plan.card)),
        },
      },
    });
    const running = runner.run();
    await expect(runner.run()).rejects.toMatchObject({ code: 'busy' });
    release?.();
    await expect(running).resolves.toMatchObject({ status: 'completed' });
    await expect(runner.run()).resolves.toMatchObject({ status: 'completed' });
  });

  it('does not call any phase when the run is already aborted', async () => {
    const interview = await finalizedInterview();
    const plan = await createPlanFixture(interview);
    let calls = 0;
    const runner = new Autopilot({
      request: request(),
      goalStore: createGoalStore(plan.card).store,
      phases: {
        interview: {
          run: () => {
            calls += 1;
            return resolved(interview);
          },
        },
        plan: {
          run: () => {
            calls += 1;
            return resolved(plan);
          },
        },
        execute: {
          run: () => {
            calls += 1;
            return unexpected();
          },
        },
        qa: {
          run: () => {
            calls += 1;
            return unexpected();
          },
        },
      },
    });
    const controller = new AbortController();
    controller.abort();
    const error = await expectAutopilotError(() => runner.run(controller.signal));

    expect(error.code).toBe('aborted');
    expect(calls).toBe(0);
  });

  it('rejects a request without repository facts before the first phase', () => {
    expect(
      () =>
        new Autopilot({
          request: { ...request(), repoFacts: [] },
          goalStore: {} as never,
          phases: {} as never,
        }),
    ).toThrow(AutopilotError);
  });

  it('rejects an invalid replan budget before the first phase', () => {
    expect(
      () =>
        new Autopilot({
          request: request(),
          goalStore: {} as never,
          phases: {} as never,
          maxReplans: 6,
        }),
    ).toThrow(AutopilotError);
  });
});
