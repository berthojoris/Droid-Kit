import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  EvidenceRegistry,
  NodeEvidenceFs,
  NodeGoalStore,
  UltragoalError,
  UltragoalLoop,
  goalArtifacts,
  parsePlanCard,
  type EvidenceSource,
  type GoalFinalGateEvidence,
  type GoalRecord,
  type PlanCard,
  type Reviewer,
  type TeamTaskInput,
  type TeamTaskResult,
  type UltragoalRunResult,
} from '../../src/index.js';
import { FakeGoalFinalGates, FakeTeamBridge } from '../../src/testing/index.js';

const GOAL_ID = 'g-22222222-2222-4222-8222-222222222222';
const SOURCE: EvidenceSource = { revision: 1, lastEventHash: 'a'.repeat(64) };
const NOW = new Date('2026-06-02T10:00:00.000Z');
const LEADER: Reviewer = { identity: 'leader-ultragoal', sessionId: 'sess-leader-ultragoal' };
const REVIEWER: Reviewer = {
  identity: 'code-reviewer-ultragoal',
  sessionId: 'sess-reviewer-ultragoal',
};
const ARCHITECT: Reviewer = {
  identity: 'architect-ultragoal',
  sessionId: 'sess-architect-ultragoal',
};

let workspace: string;
let projectRoot: string;
let card: PlanCard;
let registry: EvidenceRegistry;
let store: NodeGoalStore;
let evidenceTick = 0;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const evidenceTime = (): { startedAt: string; endedAt: string } => {
  const seconds = evidenceTick++;
  return {
    startedAt: new Date(Date.UTC(2026, 5, 2, 10, seconds, 0)).toISOString(),
    endedAt: new Date(Date.UTC(2026, 5, 2, 10, seconds, 30)).toISOString(),
  };
};

const recordEvidence = async (
  evidenceId: string,
  options: { readonly taskId?: string; readonly source?: EvidenceSource } = {},
): Promise<void> => {
  const time = evidenceTime();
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
    source: options.source ?? SOURCE,
    validator: { identity: 'validator-ultragoal' },
  });
};

const recordReview = async (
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

const recordFinalEvidence = async (
  options: { readonly architect?: boolean } = { architect: true },
): Promise<GoalFinalGateEvidence> => {
  await recordEvidence('ev-cleanup');
  await recordEvidence('ev-post-clean');
  await recordEvidence('ev-final');
  await recordEvidence('ev-review');
  await recordReview('ev-review', 'reviewer', REVIEWER);
  if (options.architect === true) {
    await recordReview('ev-review', 'architecture-reviewer', ARCHITECT);
  }
  return {
    cleanupEvidenceId: 'ev-cleanup',
    postCleanupVerificationEvidenceId: 'ev-post-clean',
    finalVerificationEvidenceId: 'ev-final',
    codeReviewEvidenceId: 'ev-review',
    architectureInvariants: [
      {
        invariant: 'The ultragoal loop only completes with approved evidence.',
        source: 'docs/ARCHITECTURE.md',
        implementationEvidenceId: 'ev-final',
        testEvidenceId: 'ev-post-clean',
        reviewEvidenceId: 'ev-review',
      },
    ],
  };
};

const dependentTasks = (): unknown[] => [
  {
    id: 'g001-core',
    title: 'Core story',
    objective: 'Complete the core story.',
    role: 'executor',
    dependencies: [],
    writePaths: ['packages/core/src/conformance'],
    acceptanceCriteria: ['Core story passes.'],
    priority: 2,
    maxAttempts: 3,
  },
  {
    id: 'g002-cli',
    title: 'CLI story',
    objective: 'Complete the CLI story.',
    role: 'executor',
    dependencies: ['g001-core'],
    writePaths: ['packages/cli/src/plan-card.ts'],
    acceptanceCriteria: ['CLI story passes.'],
    priority: 1,
    maxAttempts: 3,
  },
];

const parallelTasks = (): unknown[] => [
  {
    id: 'g001-core',
    title: 'Core story',
    objective: 'Complete the core story.',
    role: 'executor',
    dependencies: [],
    writePaths: ['packages/core/src/conformance'],
    acceptanceCriteria: ['Core story passes.'],
    priority: 2,
    maxAttempts: 3,
  },
  {
    id: 'g002-cli',
    title: 'CLI story',
    objective: 'Complete the CLI story.',
    role: 'executor',
    dependencies: [],
    writePaths: ['packages/cli/src/plan-card.ts'],
    acceptanceCriteria: ['CLI story passes.'],
    priority: 1,
    maxAttempts: 3,
  },
];

const overlappingTasks = (): unknown[] => [
  {
    id: 'g001-core',
    title: 'Core story A',
    objective: 'Complete the first core story.',
    role: 'executor',
    dependencies: [],
    writePaths: ['packages/core/src/conformance'],
    acceptanceCriteria: ['Core story A passes.'],
    priority: 2,
    maxAttempts: 3,
  },
  {
    id: 'g002-cli',
    title: 'Core story B',
    objective: 'Complete the second core story.',
    role: 'executor',
    dependencies: [],
    writePaths: ['packages/core/src/conformance'],
    acceptanceCriteria: ['Core story B passes.'],
    priority: 1,
    maxAttempts: 3,
  },
];

const createGoal = async (tasks: readonly unknown[] = dependentTasks()): Promise<GoalRecord> =>
  store.create({
    goalId: GOAL_ID,
    runId: card.plan.runId,
    title: 'Ship T034',
    objective: 'Run the goal DAG and enforce strict completion.',
    planCard: card,
    createdBy: LEADER,
    evidenceSource: SOURCE,
    tasks,
  });

const completingBridge = (counter?: { active: number; max: number }): FakeTeamBridge =>
  new FakeTeamBridge(async ({ task }: TeamTaskInput): Promise<TeamTaskResult> => {
    if (counter !== undefined) {
      counter.active += 1;
      counter.max = Math.max(counter.max, counter.active);
      await delay(20);
      counter.active -= 1;
    }
    const evidenceId = `ev-${task.id}`;
    await recordEvidence(evidenceId, { taskId: task.id });
    return {
      status: 'completed',
      evidenceIds: [evidenceId],
      summary: `completed ${task.id}`,
    };
  });

const loop = (
  bridge: FakeTeamBridge,
  finalGates?: FakeGoalFinalGates,
  options: {
    readonly maxParallel?: number;
    readonly maxTasksPerRun?: number;
    readonly retryFailed?: boolean;
  } = {},
): UltragoalLoop =>
  new UltragoalLoop({
    store,
    goalId: GOAL_ID,
    bridge,
    ...(finalGates === undefined ? {} : { finalGates }),
    planCard: card,
    ...options,
  });

const expectUltragoalCode = async (run: () => Promise<unknown>): Promise<UltragoalError> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(UltragoalError);
    return error as UltragoalError;
  }
  throw new Error('expected an UltragoalError');
};

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'omd ultragoal '));
  projectRoot = path.join(workspace, 'project');
  await mkdir(path.join(projectRoot, 'src'), { recursive: true });
  await writeFile(path.join(projectRoot, 'src', 'app.ts'), 'export const app = true;\n');
  const text = await readFile(
    path.resolve(process.cwd(), 'docs/evidence/T028/sample-card.json'),
    'utf8',
  );
  card = parsePlanCard(JSON.parse(text) as unknown);
  registry = new EvidenceRegistry({
    root: path.join(projectRoot, '.omd', 'runs', card.plan.runId),
    artifactRoot: projectRoot,
    fs: new NodeEvidenceFs(),
    clock: { now: () => new Date(Date.UTC(2026, 5, 2, 10, evidenceTick, 0)) },
  });
  store = new NodeGoalStore(projectRoot, {
    evidence: registry,
    clock: { now: () => NOW },
  });
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe('ultragoal loop execution', () => {
  it('rejects an invalid parallel or task limit before loading the goal', () => {
    expect(
      () =>
        new UltragoalLoop({
          store,
          goalId: GOAL_ID,
          bridge: completingBridge(),
          planCard: card,
          maxParallel: 0,
        }),
    ).toThrow(UltragoalError);
  });

  it('rejects a plan card that is not bound to the goal before dispatch', async () => {
    await createGoal();
    const bridge = completingBridge();
    const badCard = { ...card, cardSha256: '0'.repeat(64) };
    const runner = new UltragoalLoop({ store, goalId: GOAL_ID, bridge, planCard: badCard });
    const error = await expectUltragoalCode(() => runner.run());

    expect(error.code).toBe('invalid-input');
    expect(bridge.calls).toHaveLength(0);
    expect((await store.load(GOAL_ID)).status).toBe('active');
  });

  it('executes the dependency DAG in order and completes through strict final gates', async () => {
    await createGoal();
    const bridge = completingBridge();
    const gates = new FakeGoalFinalGates(async () => recordFinalEvidence());
    const result = await loop(bridge, gates).run();

    expect(result.status).toBe('completed');
    expect(bridge.calls.map((call) => call.task.id)).toEqual(['g001-core', 'g002-cli']);
    expect(gates.calls).toHaveLength(1);
    expect(result.goal.status).toBe('completed');
    expect(result.goal.tasks.every((task) => task.status === 'completed')).toBe(true);
    expect(result.goal.completion?.reviewer.identity).toBe(REVIEWER.identity);
    expect(result.executedTaskIds).toEqual(['g001-core', 'g002-cli']);
    expect(result.remainingTaskIds).toEqual([]);
  });

  it('runs independent stories in parallel up to maxParallel', async () => {
    await createGoal(parallelTasks());
    const counter = { active: 0, max: 0 };
    const bridge = completingBridge(counter);
    const result = await loop(bridge, new FakeGoalFinalGates(async () => recordFinalEvidence()), {
      maxParallel: 2,
    }).run();

    expect(result.status).toBe('completed');
    expect(counter.max).toBe(2);
    expect(bridge.calls).toHaveLength(2);
  });

  it('serializes stories whose write scopes overlap', async () => {
    await createGoal(overlappingTasks());
    const counter = { active: 0, max: 0 };
    const bridge = completingBridge(counter);
    const result = await loop(bridge, new FakeGoalFinalGates(async () => recordFinalEvidence()), {
      maxParallel: 2,
    }).run();

    expect(result.status).toBe('completed');
    expect(counter.max).toBe(1);
    expect(bridge.calls).toHaveLength(2);
  });

  it('reports a blocked story without closing the goal', async () => {
    await createGoal(parallelTasks());
    const bridge = new FakeTeamBridge((): Promise<TeamTaskResult> =>
      Promise.resolve({
        status: 'blocked',
        evidenceIds: [],
        summary: 'waiting for a dependency',
      }),
    );
    const gates = new FakeGoalFinalGates(async () => recordFinalEvidence());
    const result = await loop(bridge, gates).run();

    expect(result.status).toBe('blocked');
    expect(result.goal.status).toBe('active');
    expect(result.remainingTaskIds).toContain('g002-cli');
    expect(gates.calls).toHaveLength(0);
  });

  it('resumes a failed story from the persisted ledger', async () => {
    await createGoal();
    let attempts = 0;
    const bridge = new FakeTeamBridge(async ({ task }): Promise<TeamTaskResult> => {
      if (task.id === 'g001-core' && attempts === 0) {
        attempts += 1;
        throw new Error('transient worker failure');
      }
      const evidenceId = `ev-${task.id}`;
      await recordEvidence(evidenceId, { taskId: task.id });
      return { status: 'completed', evidenceIds: [evidenceId], summary: `completed ${task.id}` };
    });
    const gates = new FakeGoalFinalGates(async () => recordFinalEvidence());
    const first = await loop(bridge, gates, { retryFailed: true }).run();
    expect(first.status).toBe('failed');
    expect(first.goal.status).toBe('active');

    const second = await loop(bridge, gates, { retryFailed: true }).run();
    expect(second.status).toBe('completed');
    expect(second.goal.tasks.find((task) => task.id === 'g001-core')?.attempts).toBe(2);
    expect(second.goal.status).toBe('completed');
  });

  it('resumes a blocked story when the caller opts in', async () => {
    await createGoal();
    let blocked = false;
    const bridge = new FakeTeamBridge(async ({ task }): Promise<TeamTaskResult> => {
      if (task.id === 'g001-core' && !blocked) {
        blocked = true;
        return { status: 'blocked', evidenceIds: [], summary: 'waiting for a dependency' };
      }
      const evidenceId = `ev-${task.id}`;
      await recordEvidence(evidenceId, { taskId: task.id });
      return { status: 'completed', evidenceIds: [evidenceId], summary: `completed ${task.id}` };
    });
    const gates = new FakeGoalFinalGates(async () => recordFinalEvidence());
    const first = await loop(bridge, gates).run();
    expect(first.status).toBe('blocked');
    expect(first.goal.tasks.find((task) => task.id === 'g001-core')?.status).toBe('blocked');

    const second = await loop(bridge, gates, { retryBlocked: true }).run();
    expect(second.status).toBe('completed');
    expect(second.goal.tasks.find((task) => task.id === 'g001-core')?.attempts).toBe(2);
  });

  it('refuses a completed story whose evidence is missing from the ledger', async () => {
    await createGoal();
    const bridge = new FakeTeamBridge(({ task }): Promise<TeamTaskResult> =>
      Promise.resolve({
        status: 'completed',
        evidenceIds: [`ev-missing-${task.id}`],
        summary: `completed ${task.id}`,
      }),
    );
    const gates = new FakeGoalFinalGates(async () => recordFinalEvidence());
    const result = await loop(bridge, gates).run();

    expect(result.status).toBe('failed');
    const goal = await store.load(GOAL_ID);
    expect(goal.status).toBe('active');
    expect(goal.tasks.find((task) => task.id === 'g001-core')?.status).toBe('failed');
    expect(gates.calls).toHaveLength(0);
  });

  it('refuses to close a goal without a final gate runner', async () => {
    await createGoal();
    const bridge = completingBridge();
    const error = await expectUltragoalCode(() => loop(bridge).run());

    expect(error.code).toBe('gate-blocked');
    expect(error.blockers.join(' ')).toContain('no final gate runner');
    expect((await store.load(GOAL_ID)).status).toBe('active');
  });

  it('refuses a final gate with an invalid evidence shape', async () => {
    await createGoal();
    const bridge = completingBridge();
    const gates = new FakeGoalFinalGates((): Promise<GoalFinalGateEvidence> =>
      Promise.resolve({
        cleanupEvidenceId: 'ev-cleanup',
        postCleanupVerificationEvidenceId: 'ev-post-clean',
        finalVerificationEvidenceId: 'ev-final',
        codeReviewEvidenceId: 'ev-review',
        architectureInvariants: [],
      }),
    );
    const error = await expectUltragoalCode(() => loop(bridge, gates).run());

    expect(error.code).toBe('gate-blocked');
    expect((await store.load(GOAL_ID)).status).toBe('active');
  });

  it('refuses completion when the architect approval is missing', async () => {
    await createGoal();
    const bridge = completingBridge();
    const gates = new FakeGoalFinalGates(async () => recordFinalEvidence({ architect: false }));
    const error = await expectUltragoalCode(() => loop(bridge, gates).run());

    expect(error.code).toBe('gate-blocked');
    expect(error.blockers.join(' ')).toMatch(/architect|approval/);
    expect((await store.load(GOAL_ID)).status).toBe('active');
  });

  it('marks a running story blocked when the caller aborts', async () => {
    await createGoal();
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const controller = new AbortController();
    const bridge = new FakeTeamBridge(
      async ({ signal }): Promise<TeamTaskResult> =>
        new Promise((_, reject) => {
          started();
          signal.addEventListener(
            'abort',
            () => {
              reject(new Error('aborted'));
            },
            { once: true },
          );
        }),
    );
    const run = loop(bridge, new FakeGoalFinalGates(async () => recordFinalEvidence())).run(
      controller.signal,
    );
    await startedPromise;
    controller.abort();
    const error = await expectUltragoalCode(() => run);

    expect(error.code).toBe('aborted');
    const goal = await store.load(GOAL_ID);
    expect(goal.tasks.find((task) => task.id === 'g001-core')?.status).toBe('blocked');
    expect(goal.status).toBe('active');
  });

  it('settles every running story when a parallel batch is aborted', async () => {
    await createGoal(parallelTasks());
    let startedCount = 0;
    let bothStarted!: () => void;
    const bothStartedPromise = new Promise<void>((resolve) => {
      bothStarted = resolve;
    });
    const controller = new AbortController();
    const bridge = new FakeTeamBridge(
      async ({ signal }): Promise<TeamTaskResult> =>
        new Promise((_, reject) => {
          startedCount += 1;
          if (startedCount === 2) bothStarted();
          signal.addEventListener(
            'abort',
            () => {
              reject(new Error('aborted'));
            },
            { once: true },
          );
        }),
    );
    const run = loop(bridge, new FakeGoalFinalGates(async () => recordFinalEvidence()), {
      maxParallel: 2,
    }).run(controller.signal);
    await bothStartedPromise;
    controller.abort();
    const error = await expectUltragoalCode(() => run);

    expect(error.code).toBe('aborted');
    const goal = await store.load(GOAL_ID);
    expect(goal.tasks.map((task) => task.status)).toEqual(['blocked', 'blocked']);
    expect(goal.status).toBe('active');
  });

  it('reports a mixed failed and blocked batch as failed', async () => {
    await createGoal(parallelTasks());
    const bridge = new FakeTeamBridge(({ task }): Promise<TeamTaskResult> =>
      Promise.resolve(
        task.id === 'g001-core'
          ? { status: 'failed', evidenceIds: [], summary: 'failed' }
          : { status: 'blocked', evidenceIds: [], summary: 'blocked' },
      ),
    );
    const result = await loop(bridge, new FakeGoalFinalGates(async () => recordFinalEvidence()), {
      maxParallel: 2,
    }).run();

    expect(result.status).toBe('failed');
    expect(result.goal.tasks.map((task) => task.status)).toEqual(['failed', 'blocked']);
  });

  it('rejects malformed bridge results before they can complete a task', async () => {
    await createGoal();
    const bridge = new FakeTeamBridge(({ task }): Promise<TeamTaskResult> =>
      Promise.resolve({
        status: 'completed',
        evidenceIds: [`ev-${task.id}`, `ev-${task.id}`],
        summary: 'duplicate evidence',
      }),
    );
    const result = await loop(bridge).run();

    expect(result.status).toBe('failed');
    expect((await store.load(GOAL_ID)).tasks[0]?.status).toBe('failed');
  });

  it('serializes concurrent runs on one loop instance', async () => {
    await createGoal();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const bridge = new FakeTeamBridge(async ({ task }): Promise<TeamTaskResult> => {
      started();
      await released;
      const evidenceId = `ev-${task.id}`;
      await recordEvidence(evidenceId, { taskId: task.id });
      return { status: 'completed', evidenceIds: [evidenceId], summary: `completed ${task.id}` };
    });
    const runner = loop(bridge, new FakeGoalFinalGates(async () => recordFinalEvidence()));
    const first = runner.run();
    await startedPromise;
    const second = await expectUltragoalCode(() => runner.run());
    expect(second.code).toBe('busy');
    release();
    const result: UltragoalRunResult = await first;
    expect(result.status).toBe('completed');
  });

  it('does not store a bridge error message in the ledger', async () => {
    await createGoal();
    const bridge = new FakeTeamBridge((): Promise<TeamTaskResult> => {
      throw new Error('token=ultragoal-secret');
    });
    const result = await loop(bridge).run();

    expect(result.status).toBe('failed');
    const ledger = await readFile(goalArtifacts(projectRoot, GOAL_ID).ledgerPath, 'utf8');
    expect(ledger).not.toContain('ultragoal-secret');
    expect(ledger).not.toContain('token=');
  });

  it('does not persist a returned bridge summary', async () => {
    await createGoal(dependentTasks().slice(0, 1));
    const bridge = new FakeTeamBridge(async ({ task }): Promise<TeamTaskResult> => {
      const evidenceId = `ev-${task.id}`;
      await recordEvidence(evidenceId, { taskId: task.id });
      return {
        status: 'completed',
        evidenceIds: [evidenceId],
        summary: 'token=ultragoal-summary-secret prompt=private',
      };
    });
    const error = await expectUltragoalCode(() => loop(bridge).run());

    expect(error.code).toBe('gate-blocked');
    const ledger = await readFile(goalArtifacts(projectRoot, GOAL_ID).ledgerPath, 'utf8');
    expect(ledger).not.toContain('ultragoal-summary-secret');
    expect(ledger).not.toContain('prompt=private');
  });

  it('bounds one run at maxTasksPerRun and resumes the remaining work', async () => {
    await createGoal();
    const bridge = completingBridge();
    const gates = new FakeGoalFinalGates(async () => recordFinalEvidence());
    const runner = loop(bridge, gates, { maxTasksPerRun: 1 });
    const error = await expectUltragoalCode(() => runner.run());

    expect(error.code).toBe('iteration-limit');
    let goal = await store.load(GOAL_ID);
    expect(goal.tasks.find((task) => task.id === 'g001-core')?.status).toBe('completed');
    expect(goal.tasks.find((task) => task.id === 'g002-cli')?.status).toBe('pending');

    const resumed = await loop(bridge, gates).run();
    expect(resumed.status).toBe('completed');
    expect(resumed.executedTaskIds).toEqual(['g002-cli']);
    goal = await store.load(GOAL_ID);
    expect(goal.status).toBe('completed');
  });

  it('returns completed on a second run without redispatching tasks', async () => {
    await createGoal();
    const bridge = completingBridge();
    const gates = new FakeGoalFinalGates(async () => recordFinalEvidence());
    const runner = loop(bridge, gates);
    await runner.run();
    const again = await runner.run();

    expect(again.status).toBe('completed');
    expect(bridge.calls).toHaveLength(2);
    expect(gates.calls).toHaveLength(1);
  });
});
