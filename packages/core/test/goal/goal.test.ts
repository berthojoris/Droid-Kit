import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  EvidenceRegistry,
  GoalError,
  NodeEvidenceFs,
  NodeGoalStore,
  goalArtifacts,
  parsePlanCard,
  type EvidenceSource,
  type GoalRecord,
  type PlanCard,
  type Reviewer,
} from '../../src/index.js';

const GOAL_ID = 'g-11111111-1111-4111-8111-111111111111';
const SOURCE: EvidenceSource = { revision: 1, lastEventHash: 'a'.repeat(64) };
const NOW = new Date('2026-06-01T10:00:00.000Z');
const LEADER: Reviewer = { identity: 'leader-goal', sessionId: 'sess-leader-goal' };
const REVIEWER: Reviewer = { identity: 'code-reviewer-goal', sessionId: 'sess-reviewer-goal' };
const ARCHITECT: Reviewer = {
  identity: 'architect-goal',
  sessionId: 'sess-architect-goal',
};

let workspace: string;
let projectRoot: string;
let card: PlanCard;
let registry: EvidenceRegistry;
let store: NodeGoalStore;
let evidenceTick = 0;

const fixedClock = { now: (): Date => NOW };

const loadCard = async (): Promise<PlanCard> => {
  const text = await readFile(
    path.resolve(process.cwd(), 'docs/evidence/T028/sample-card.json'),
    'utf8',
  );
  return parsePlanCard(JSON.parse(text) as unknown);
};

const createStore = (): NodeGoalStore =>
  new NodeGoalStore(projectRoot, { evidence: registry, clock: fixedClock });

const evidenceTime = (): { startedAt: string; endedAt: string } => {
  const seconds = evidenceTick++;
  return {
    startedAt: new Date(Date.UTC(2026, 5, 1, 10, seconds, 0)).toISOString(),
    endedAt: new Date(Date.UTC(2026, 5, 1, 10, seconds, 30)).toISOString(),
  };
};

const recordEvidence = async (
  evidenceId: string,
  options: {
    readonly taskId?: string;
    readonly status?: 'pass' | 'fail' | 'unknown' | 'blocked';
    readonly planRevision?: number;
    readonly source?: EvidenceSource;
    readonly exitCode?: number;
  } = {},
): Promise<void> => {
  const time = evidenceTime();
  await registry.recordEvidence({
    evidence: {
      schemaVersion: 1,
      evidenceId,
      runId: card.plan.runId,
      planRevision: options.planRevision ?? card.plan.revision,
      ...(options.taskId === undefined ? {} : { taskId: options.taskId }),
      repoBase: 'b'.repeat(40),
      argv: ['pnpm', 'exec', 'vitest', 'run'],
      cwd: 'packages/core',
      startedAt: time.startedAt,
      endedAt: time.endedAt,
      exitCode: options.exitCode ?? 0,
      status: options.status ?? 'pass',
      artifacts: [],
    },
    source: options.source ?? SOURCE,
    validator: { identity: 'validator-goal' },
  });
};

const recordReview = async (
  evidenceId: string,
  role: 'reviewer' | 'architecture-reviewer',
  reviewer: Reviewer,
  author: Reviewer = LEADER,
  verdict: 'approve' | 'reject' = 'approve',
): Promise<void> => {
  const record = await registry.readRecord(evidenceId, SOURCE);
  await registry.recordReview({
    record,
    role,
    verdict,
    reviewer,
    author,
  });
};

const tasks = (): unknown[] => [
  {
    id: 'g001-core',
    title: 'Build the goal core',
    objective: 'Persist the goal state and its task DAG.',
    role: 'executor',
    dependencies: [],
    writePaths: ['packages/core/src/conformance'],
    acceptanceCriteria: ['The goal loads after a partial checkpoint.'],
    priority: 2,
    maxAttempts: 3,
  },
  {
    id: 'g002-cli',
    title: 'Wire the CLI surface',
    objective: 'Expose the goal status through the read-only CLI.',
    role: 'executor',
    dependencies: ['g001-core'],
    writePaths: ['packages/cli/src/plan-card.ts'],
    acceptanceCriteria: ['The CLI can read the goal state.'],
    priority: 1,
    maxAttempts: 3,
  },
];

const createGoal = async (): Promise<GoalRecord> => {
  return store.create({
    goalId: GOAL_ID,
    runId: card.plan.runId,
    title: 'Ship the T029 goal manager',
    objective: 'Build a durable goal ledger with strict completion gates.',
    planCard: card,
    createdBy: LEADER,
    evidenceSource: SOURCE,
    tasks: tasks(),
  });
};

const expectGoalCode = async (run: () => Promise<unknown>): Promise<GoalError> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(GoalError);
    return error as GoalError;
  }
  throw new Error('expected a GoalError');
};

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'omd goal '));
  projectRoot = path.join(workspace, 'project');
  await mkdir(path.join(projectRoot, 'src'), { recursive: true });
  await writeFile(path.join(projectRoot, 'src', 'app.ts'), 'export const app = true;\n');
  await mkdir(path.join(projectRoot, '.omd', 'runs', '99999999-9999-4999-8999-999999999999'), {
    recursive: true,
  });
  card = await loadCard();
  registry = new EvidenceRegistry({
    root: path.join(projectRoot, '.omd', 'runs', card.plan.runId),
    artifactRoot: projectRoot,
    fs: new NodeEvidenceFs(),
    clock: { now: () => new Date(Date.UTC(2026, 5, 1, 10, evidenceTick++, 0)) },
  });
  store = createStore();
});

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true });
});

describe('goal creation and DAG validation', () => {
  it('persists an approved goal, immutable revision and resumable task view', async () => {
    const created = await createGoal();
    const status = await store.status(GOAL_ID);

    expect(created.status).toBe('active');
    expect(created.revision).toBe(1);
    expect(created.plan.planId).toBe(card.plan.planId);
    expect(created.plan.cardSha256).toBe(card.cardSha256);
    expect(created.scope).toEqual(card.plan.affectedPaths.map((entry) => entry.path));
    expect(status.readyTaskIds).toEqual(['g001-core']);
    expect(await readFile(path.join(projectRoot, 'src', 'app.ts'), 'utf8')).toBe(
      'export const app = true;\n',
    );

    const artifacts = goalArtifacts(projectRoot, GOAL_ID);
    expect(await readdir(artifacts.revisionsDirectory)).toEqual(['000001']);
    expect(await readFile(artifacts.recordPath, 'utf8')).toContain('"goalId"');
    const ledger = await readFile(artifacts.ledgerPath, 'utf8');
    expect(ledger.trim().split('\n')).toHaveLength(1);

    const loaded = await store.load(GOAL_ID);
    expect(loaded.recordSha256).toBe(created.recordSha256);

    const duplicate = await expectGoalCode(() => createGoal());
    expect(duplicate.code).toBe('goal-exists');
    expect((await store.load(GOAL_ID)).recordSha256).toBe(created.recordSha256);
  });

  it('rejects a cycle, a missing dependency and a write outside the plan scope', async () => {
    const cycle = await expectGoalCode(() =>
      store.create({
        goalId: GOAL_ID,
        runId: card.plan.runId,
        title: 'Bad goal',
        objective: 'Reject invalid DAGs.',
        planCard: card,
        createdBy: LEADER,
        evidenceSource: SOURCE,
        tasks: [
          {
            id: 'g001-a',
            title: 'A',
            objective: 'A',
            dependencies: ['g002-b'],
            acceptanceCriteria: ['a'],
          },
          {
            id: 'g002-b',
            title: 'B',
            objective: 'B',
            dependencies: ['g001-a'],
            acceptanceCriteria: ['b'],
          },
        ],
      }),
    );
    expect(cycle.code).toBe('invalid-input');

    const missing = await expectGoalCode(() =>
      store.create({
        goalId: GOAL_ID,
        runId: card.plan.runId,
        title: 'Bad goal',
        objective: 'Reject invalid DAGs.',
        planCard: card,
        createdBy: LEADER,
        evidenceSource: SOURCE,
        tasks: [
          {
            id: 'g001-a',
            title: 'A',
            objective: 'A',
            dependencies: ['g002-missing'],
            acceptanceCriteria: ['a'],
          },
        ],
      }),
    );
    expect(missing.code).toBe('invalid-input');

    const outside = await expectGoalCode(() =>
      store.create({
        goalId: GOAL_ID,
        runId: card.plan.runId,
        title: 'Bad goal',
        objective: 'Reject writes outside the plan.',
        planCard: card,
        createdBy: LEADER,
        evidenceSource: SOURCE,
        tasks: [
          {
            id: 'g001-a',
            title: 'A',
            objective: 'A',
            writePaths: ['src/app.ts'],
            acceptanceCriteria: ['a'],
          },
        ],
      }),
    );
    expect(outside.code).toBe('invalid-input');
    await expect(store.load(GOAL_ID)).rejects.toMatchObject({ code: 'goal-missing' });
  });

  it('rejects a plan without an execution authorization', async () => {
    const rejected = {
      ...card,
      gate: { ...card.gate, approved: false, executionAuthorized: false },
    };
    const error = await expectGoalCode(() =>
      store.create({
        goalId: GOAL_ID,
        runId: card.plan.runId,
        title: 'Unapproved goal',
        objective: 'Do not start.',
        planCard: rejected,
        createdBy: LEADER,
        evidenceSource: SOURCE,
        tasks: tasks(),
      }),
    );
    expect(error.code).toBe('invalid-input');
  });
});

describe('goal checkpoints and evidence freshness', () => {
  it('moves a task through running to completed and resumes from disk', async () => {
    await createGoal();
    const running = await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 1,
      taskId: 'g001-core',
      status: 'running',
      evidenceIds: [],
      summary: 'started',
    });
    expect(running.tasks.find((task) => task.id === 'g001-core')?.attempts).toBe(1);

    await recordEvidence('ev-core-pass', { taskId: 'g001-core' });
    const conflict = await expectGoalCode(() =>
      store.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 1,
        taskId: 'g001-core',
        status: 'completed',
        evidenceIds: ['ev-core-pass'],
        summary: 'stale writer',
      }),
    );
    expect(conflict.code).toBe('state-invalid');

    const completed = await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 2,
      taskId: 'g001-core',
      status: 'completed',
      evidenceIds: ['ev-core-pass'],
      summary: 'core done',
    });
    expect(completed.revision).toBe(3);
    expect(completed.tasks.find((task) => task.id === 'g001-core')?.status).toBe('completed');

    store = createStore();
    const reloaded = await store.load(GOAL_ID);
    expect(reloaded.recordSha256).toBe(completed.recordSha256);
    expect((await store.status(GOAL_ID)).readyTaskIds).toEqual(['g002-cli']);
    expect(await readFile(path.join(projectRoot, 'src', 'app.ts'), 'utf8')).toBe(
      'export const app = true;\n',
    );
  });

  it('rejects stale, failed, missing and wrong-task evidence without a new revision', async () => {
    await createGoal();
    await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 1,
      taskId: 'g001-core',
      status: 'running',
      evidenceIds: [],
      summary: 'started',
    });

    await recordEvidence('ev-stale', {
      taskId: 'g001-core',
      source: { revision: SOURCE.revision + 1, lastEventHash: 'c'.repeat(64) },
    });
    const stale = await expectGoalCode(() =>
      store.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 2,
        taskId: 'g001-core',
        status: 'completed',
        evidenceIds: ['ev-stale'],
        summary: 'stale',
      }),
    );
    expect(stale.code).toBe('stale-evidence');

    await recordEvidence('ev-failed', { taskId: 'g001-core', status: 'fail' });
    const failed = await expectGoalCode(() =>
      store.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 2,
        taskId: 'g001-core',
        status: 'completed',
        evidenceIds: ['ev-failed'],
        summary: 'failed',
      }),
    );
    expect(failed.code).toBe('gate-blocked');

    const missing = await expectGoalCode(() =>
      store.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 2,
        taskId: 'g001-core',
        status: 'completed',
        evidenceIds: ['ev-does-not-exist'],
        summary: 'missing',
      }),
    );
    expect(missing.code).toBe('invalid-input');

    await recordEvidence('ev-other-task', { taskId: 'g002-cli' });
    const wrongTask = await expectGoalCode(() =>
      store.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 2,
        taskId: 'g001-core',
        status: 'completed',
        evidenceIds: ['ev-other-task'],
        summary: 'wrong task',
      }),
    );
    expect(wrongTask.code).toBe('invalid-input');
    expect((await store.load(GOAL_ID)).revision).toBe(2);
  });

  it('rejects completion before dependencies and an exhausted attempt budget', async () => {
    await createGoal();
    const dependency = await expectGoalCode(() =>
      store.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 1,
        taskId: 'g002-cli',
        status: 'running',
        evidenceIds: [],
        summary: 'too early',
      }),
    );
    expect(dependency.code).toBe('gate-blocked');

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await store.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 1 + (attempt - 1) * 2,
        taskId: 'g001-core',
        status: 'running',
        evidenceIds: [],
        summary: `attempt ${String(attempt)}`,
      });
      await store.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 2 + (attempt - 1) * 2,
        taskId: 'g001-core',
        status: 'failed',
        evidenceIds: [],
        summary: `failure ${String(attempt)}`,
      });
    }
    const exhausted = await expectGoalCode(() =>
      store.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 7,
        taskId: 'g001-core',
        status: 'running',
        evidenceIds: [],
        summary: 'one too many',
      }),
    );
    expect(exhausted.code).toBe('gate-blocked');
  });

  it('rejects a clock that would make the ledger timestamps go backwards', async () => {
    await createGoal();
    const backwards = new NodeGoalStore(projectRoot, {
      evidence: registry,
      clock: { now: () => new Date(NOW.getTime() - 1) },
    });
    const moved = await expectGoalCode(() =>
      backwards.checkpoint({
        goalId: GOAL_ID,
        expectedRevision: 1,
        taskId: 'g001-core',
        status: 'running',
        evidenceIds: [],
        summary: 'backwards clock',
      }),
    );
    expect(moved.code).toBe('state-invalid');
    expect((await store.load(GOAL_ID)).revision).toBe(1);
  });
});

describe('goal steering', () => {
  it('adds, annotates, revises and reorders pending work without deleting history', async () => {
    await createGoal();
    const added = await store.steer({
      goalId: GOAL_ID,
      expectedRevision: 1,
      directive: {
        kind: 'add',
        task: {
          id: 'g003-docs',
          title: 'Document the goal',
          objective: 'Write the operator note.',
          dependencies: ['g001-core'],
          writePaths: ['packages/core/src/conformance'],
          acceptanceCriteria: ['The goal has a note.'],
          priority: 1,
        },
        reason: 'The accepted plan includes a note.',
      },
    });
    expect(added.tasks.map((task) => task.id)).toContain('g003-docs');

    const annotated = await store.steer({
      goalId: GOAL_ID,
      expectedRevision: 2,
      directive: {
        kind: 'annotate',
        note: 'Keep the branch read-only.',
        taskId: 'g003-docs',
        reason: 'operator note',
      },
    });
    expect(annotated.annotations.at(-1)?.note).toContain('Keep the branch read-only.');

    const revised = await store.steer({
      goalId: GOAL_ID,
      expectedRevision: 3,
      directive: {
        kind: 'revise',
        taskId: 'g003-docs',
        title: 'Document the goal ledger',
        reason: 'Clarify the wording.',
      },
    });
    expect(revised.tasks.find((task) => task.id === 'g003-docs')?.title).toBe(
      'Document the goal ledger',
    );

    const reordered = await store.steer({
      goalId: GOAL_ID,
      expectedRevision: 4,
      directive: {
        kind: 'reorder',
        order: ['g003-docs', 'g002-cli', 'g001-core'],
        reason: 'Prioritize the note.',
      },
    });
    const order = reordered.tasks
      .filter((task) => task.status === 'pending')
      .sort((left, right) => right.priority - left.priority)
      .map((task) => task.id);
    expect(order[0]).toBe('g003-docs');
    expect((await store.load(GOAL_ID)).revision).toBe(5);
    const artifacts = goalArtifacts(projectRoot, GOAL_ID);
    expect(await readdir(artifacts.revisionsDirectory)).toHaveLength(5);
    expect(await readFile(artifacts.revisionPath(1), 'utf8')).toContain(
      'Ship the T029 goal manager',
    );
    expect(await readFile(artifacts.revisionPath(1), 'utf8')).not.toContain(
      'Document the goal ledger',
    );
  });

  it('requires a replacement for a task with dependents and skips superseded work', async () => {
    await createGoal();
    const blocked = await expectGoalCode(() =>
      store.steer({
        goalId: GOAL_ID,
        expectedRevision: 1,
        directive: {
          kind: 'supersede',
          taskId: 'g001-core',
          reason: 'the core is no longer needed',
        },
      }),
    );
    expect(blocked.code).toBe('invalid-input');

    const superseded = await store.steer({
      goalId: GOAL_ID,
      expectedRevision: 1,
      directive: {
        kind: 'supersede',
        taskId: 'g002-cli',
        reason: 'the CLI is delivered elsewhere',
      },
    });
    expect(superseded.tasks.find((task) => task.id === 'g002-cli')?.status).toBe('superseded');
    expect((await store.status(GOAL_ID)).readyTaskIds).toEqual(['g001-core']);

    const revise = await expectGoalCode(() =>
      store.steer({
        goalId: GOAL_ID,
        expectedRevision: 2,
        directive: {
          kind: 'revise',
          taskId: 'g002-cli',
          title: 'No longer allowed',
          reason: 'superseded work is terminal',
        },
      }),
    );
    expect(revise.code).toBe('invalid-input');
  });

  it('rejects a new dependency on superseded work', async () => {
    await createGoal();
    await store.steer({
      goalId: GOAL_ID,
      expectedRevision: 1,
      directive: {
        kind: 'supersede',
        taskId: 'g002-cli',
        reason: 'the CLI is delivered elsewhere',
      },
    });
    const blocked = await expectGoalCode(() =>
      store.steer({
        goalId: GOAL_ID,
        expectedRevision: 2,
        directive: {
          kind: 'add',
          task: {
            id: 'g003-docs',
            title: 'Document the goal',
            objective: 'Write the operator note.',
            dependencies: ['g002-cli'],
            writePaths: ['packages/core/src/conformance'],
            acceptanceCriteria: ['The goal has a note.'],
          },
          reason: 'invalid dependency',
        },
      }),
    );
    expect(blocked.code).toBe('invalid-input');
    expect((await store.load(GOAL_ID)).revision).toBe(2);
  });

  it('splits a pending task only when the parts preserve its paths and criteria', async () => {
    await createGoal();
    const bad = await expectGoalCode(() =>
      store.steer({
        goalId: GOAL_ID,
        expectedRevision: 1,
        directive: {
          kind: 'split',
          taskId: 'g002-cli',
          parts: [
            {
              id: 'g002-cli-a',
              title: 'Part A',
              objective: 'A',
              writePaths: ['packages/cli/src/plan-card.ts'],
              acceptanceCriteria: ['different'],
            },
            {
              id: 'g002-cli-b',
              title: 'Part B',
              objective: 'B',
              writePaths: ['packages/cli/src/plan-card.ts'],
              acceptanceCriteria: ['another outcome'],
            },
          ],
          reason: 'split',
        },
      }),
    );
    expect(bad.code).toBe('invalid-input');

    const split = await store.steer({
      goalId: GOAL_ID,
      expectedRevision: 1,
      directive: {
        kind: 'split',
        taskId: 'g002-cli',
        parts: [
          {
            id: 'g002-cli-a',
            title: 'Part A',
            objective: 'A',
            writePaths: ['packages/cli/src/plan-card.ts'],
            acceptanceCriteria: ['The CLI can read the goal state.'],
          },
          {
            id: 'g002-cli-b',
            title: 'Part B',
            objective: 'B',
            writePaths: ['packages/cli/src/plan-card.ts'],
            acceptanceCriteria: ['The CLI can read the goal state.'],
          },
        ],
        reason: 'split the CLI work',
      },
    });
    expect(split.tasks.find((task) => task.id === 'g002-cli')?.status).toBe('superseded');
    expect(split.tasks.filter((task) => task.id.startsWith('g002-cli-'))).toHaveLength(2);
    expect((await store.status(GOAL_ID)).supersededTasks).toBe(1);
  });

  it('rejects a revision of completed work and an invalid dependency addition', async () => {
    await createGoal();
    await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 1,
      taskId: 'g001-core',
      status: 'running',
      evidenceIds: [],
      summary: 'started',
    });
    await recordEvidence('ev-core-done', { taskId: 'g001-core' });
    await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 2,
      taskId: 'g001-core',
      status: 'completed',
      evidenceIds: ['ev-core-done'],
      summary: 'done',
    });

    const revise = await expectGoalCode(() =>
      store.steer({
        goalId: GOAL_ID,
        expectedRevision: 3,
        directive: {
          kind: 'revise',
          taskId: 'g001-core',
          title: 'Cannot rewrite history',
          reason: 'blocked',
        },
      }),
    );
    expect(revise.code).toBe('invalid-input');

    const cycle = await expectGoalCode(() =>
      store.steer({
        goalId: GOAL_ID,
        expectedRevision: 3,
        directive: {
          kind: 'add',
          task: {
            id: 'g003-cycle',
            title: 'Cycle',
            objective: 'Cycle',
            dependencies: ['g003-cycle'],
            acceptanceCriteria: ['cycle'],
          },
          reason: 'bad add',
        },
      }),
    );
    expect(cycle.code).toBe('invalid-input');
    expect((await store.load(GOAL_ID)).revision).toBe(3);
  });
});

describe('goal completion gates', () => {
  const completeFirstTask = async (): Promise<void> => {
    await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 1,
      taskId: 'g001-core',
      status: 'running',
      evidenceIds: [],
      summary: 'started',
    });
    await recordEvidence('ev-core-done', { taskId: 'g001-core' });
    await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 2,
      taskId: 'g001-core',
      status: 'completed',
      evidenceIds: ['ev-core-done'],
      summary: 'done',
    });
  };

  const completeSecondTask = async (): Promise<void> => {
    await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 3,
      taskId: 'g002-cli',
      status: 'running',
      evidenceIds: [],
      summary: 'started',
    });
    await recordEvidence('ev-cli-done', { taskId: 'g002-cli' });
    await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 4,
      taskId: 'g002-cli',
      status: 'completed',
      evidenceIds: ['ev-cli-done'],
      summary: 'done',
    });
  };

  const completionInput = (expectedRevision = 5): Record<string, unknown> => ({
    goalId: GOAL_ID,
    expectedRevision,
    planCard: card,
    cleanupEvidenceId: 'ev-cleanup',
    postCleanupVerificationEvidenceId: 'ev-post-clean',
    finalVerificationEvidenceId: 'ev-final',
    codeReviewEvidenceId: 'ev-review',
    architectureInvariants: [
      {
        invariant: 'The goal only writes inside the approved plan scope.',
        source: 'docs/ARCHITECTURE.md',
        implementationEvidenceId: 'ev-final',
        testEvidenceId: 'ev-post-clean',
        reviewEvidenceId: 'ev-review',
      },
    ],
  });

  it('blocks an incomplete task set and an incomplete final quality gate', async () => {
    await createGoal();
    await completeFirstTask();
    const incomplete = await expectGoalCode(() => store.complete(completionInput(3)));
    expect(incomplete.code).toBe('gate-blocked');
    expect(incomplete.blockers.join(' ')).toContain('g002-cli');

    await completeSecondTask();
    const missingGate = await expectGoalCode(() => store.complete(completionInput()));
    expect(missingGate.code).toBe('gate-blocked');
    expect(missingGate.blockers.join(' ')).toContain('missing or malformed');
  });

  it('completes only with fresh ordered evidence and independent approvals', async () => {
    await createGoal();
    await completeFirstTask();
    await completeSecondTask();
    await recordEvidence('ev-cleanup');
    await recordEvidence('ev-post-clean');
    await recordEvidence('ev-final');
    await recordEvidence('ev-review');
    await recordReview('ev-review', 'reviewer', REVIEWER);
    await recordReview('ev-review', 'architecture-reviewer', ARCHITECT);

    const completed = await store.complete(completionInput());
    expect(completed.status).toBe('completed');
    expect(completed.completion?.reviewer.identity).toBe(REVIEWER.identity);
    expect(completed.completion?.architect.identity).toBe(ARCHITECT.identity);
    expect((await store.load(GOAL_ID)).status).toBe('completed');

    const again = await expectGoalCode(() => store.complete(completionInput()));
    expect(again.code).toBe('state-invalid');
  });

  it('rejects duplicate evidence for one invariant proof', async () => {
    await createGoal();
    await completeFirstTask();
    await completeSecondTask();
    await recordEvidence('ev-cleanup');
    await recordEvidence('ev-post-clean');
    await recordEvidence('ev-final');
    await recordEvidence('ev-review');
    await recordReview('ev-review', 'reviewer', REVIEWER);
    await recordReview('ev-review', 'architecture-reviewer', ARCHITECT);

    const input = completionInput();
    input.architectureInvariants = [
      {
        invariant: 'The goal only writes inside the approved plan scope.',
        source: 'docs/ARCHITECTURE.md',
        implementationEvidenceId: 'ev-final',
        testEvidenceId: 'ev-final',
        reviewEvidenceId: 'ev-review',
      },
    ];
    const duplicate = await expectGoalCode(() => store.complete(input));
    expect(duplicate.code).toBe('gate-blocked');
    expect(duplicate.blockers.join(' ')).toContain('distinct');
    expect((await store.load(GOAL_ID)).status).toBe('active');
  });

  it('rejects stale or non-independent final reviews', async () => {
    await createGoal();
    await completeFirstTask();
    await completeSecondTask();
    await recordEvidence('ev-cleanup');
    await recordEvidence('ev-post-clean');
    await recordEvidence('ev-final');
    await recordEvidence('ev-review');
    await recordReview('ev-review', 'reviewer', LEADER, {
      identity: 'other-author',
      sessionId: 'sess-other-author',
    });
    await recordReview('ev-review', 'architecture-reviewer', ARCHITECT);

    const author = await expectGoalCode(() => store.complete(completionInput()));
    expect(author.code).toBe('gate-blocked');
    expect(author.blockers.join(' ')).toContain('author');
  });

  it('rejects a rejected approval and final evidence from another source', async () => {
    await createGoal();
    await completeFirstTask();
    await completeSecondTask();
    await recordEvidence('ev-cleanup');
    await recordEvidence('ev-post-clean');
    await recordEvidence('ev-final');
    await recordEvidence('ev-review');
    await recordReview('ev-review', 'reviewer', REVIEWER, LEADER, 'reject');
    await recordReview('ev-review', 'architecture-reviewer', ARCHITECT);
    const rejected = await expectGoalCode(() => store.complete(completionInput()));
    expect(rejected.code).toBe('gate-blocked');
    expect(rejected.blockers.join(' ')).toContain('reviewer');

    await recordEvidence('ev-review-stale', {
      source: { revision: SOURCE.revision + 1, lastEventHash: 'c'.repeat(64) },
    });
    const input = completionInput();
    input.codeReviewEvidenceId = 'ev-review-stale';
    const stale = await expectGoalCode(() => store.complete(input));
    expect(stale.code).toBe('stale-evidence');
  });

  it('rejects tampered revisions and a ledger whose head was rolled back', async () => {
    await createGoal();
    const artifacts = goalArtifacts(projectRoot, GOAL_ID);
    const revisionPath = artifacts.revisionPath(1);
    const original = await readFile(revisionPath, 'utf8');
    await writeFile(revisionPath, original.replace('Ship the T029', 'Tampered'), 'utf8');
    await expect(store.load(GOAL_ID)).rejects.toMatchObject({ code: 'state-invalid' });

    await writeFile(revisionPath, original, 'utf8');
    await writeFile(artifacts.recordPath, original, 'utf8');
    const ledger = await readFile(artifacts.ledgerPath, 'utf8');
    await writeFile(artifacts.ledgerPath, '', 'utf8');
    await expect(store.load(GOAL_ID)).rejects.toMatchObject({ code: 'state-invalid' });
    await writeFile(artifacts.ledgerPath, ledger, 'utf8');
    await expect(store.load(GOAL_ID)).resolves.toMatchObject({ revision: 1 });
  });

  it('repairs a stale root projection while ignoring an atomic temp file', async () => {
    await createGoal();
    const artifacts = goalArtifacts(projectRoot, GOAL_ID);
    const firstRoot = await readFile(artifacts.recordPath, 'utf8');
    await store.checkpoint({
      goalId: GOAL_ID,
      expectedRevision: 1,
      taskId: 'g001-core',
      status: 'running',
      evidenceIds: [],
      summary: 'started',
    });
    await writeFile(artifacts.recordPath, firstRoot, 'utf8');
    await writeFile(path.join(artifacts.directory, '.goal.json.deadbeef.tmp'), 'partial', 'utf8');

    const repaired = await store.load(GOAL_ID);
    expect(repaired.revision).toBe(2);
    expect(await readFile(artifacts.recordPath, 'utf8')).not.toBe(firstRoot);

    await rm(artifacts.recordPath);
    await expect(store.load(GOAL_ID)).resolves.toMatchObject({ revision: 2 });
  });

  it('rejects a root projection that is not a verified revision', async () => {
    await createGoal();
    const artifacts = goalArtifacts(projectRoot, GOAL_ID);
    await writeFile(artifacts.recordPath, '{"tampered":true}\n', 'utf8');
    await expect(store.load(GOAL_ID)).rejects.toMatchObject({ code: 'state-invalid' });
  });
});
