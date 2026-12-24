import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  EvidenceRegistry,
  NodeEvidenceFs,
  NodeGoalStore,
  UltragoalLoop,
  parsePlanCard,
} from '../../../packages/core/dist/index.js';
import { FakeGoalFinalGates, FakeTeamBridge } from '../../../packages/core/dist/testing/index.js';

const SOURCE = { revision: 1, lastEventHash: 'a'.repeat(64) };
const LEADER = { identity: 'flow-leader', sessionId: 'sess-flow-leader' };
const REVIEWER = { identity: 'flow-reviewer', sessionId: 'sess-flow-reviewer' };
const ARCHITECT = { identity: 'flow-architect', sessionId: 'sess-flow-architect' };
const NOW = new Date('2026-06-03T10:00:00.000Z');
const GOAL_ONE = 'g-33333333-3333-4333-8333-333333333331';
const GOAL_TWO = 'g-33333333-3333-4333-8333-333333333332';
let tick = 0;

const out = (key, value) => {
  process.stdout.write(`${key}=${String(value)}\n`);
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const evidenceTime = () => {
  const second = tick++;
  return {
    startedAt: new Date(Date.UTC(2026, 5, 3, 10, second, 0)).toISOString(),
    endedAt: new Date(Date.UTC(2026, 5, 3, 10, second, 30)).toISOString(),
  };
};

const tasks = (prefix) => [
  {
    id: 'g001-core',
    title: `${prefix} core story`,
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
    title: `${prefix} CLI story`,
    objective: 'Complete the CLI story.',
    role: 'executor',
    dependencies: [],
    writePaths: ['packages/cli/src/plan-card.ts'],
    acceptanceCriteria: ['CLI story passes.'],
    priority: 1,
    maxAttempts: 3,
  },
  {
    id: 'g003-final',
    title: `${prefix} final story`,
    objective: 'Complete the dependent final story.',
    role: 'executor',
    dependencies: ['g001-core', 'g002-cli'],
    writePaths: ['packages/core/src/conformance'],
    acceptanceCriteria: ['Final story passes.'],
    priority: 0,
    maxAttempts: 3,
  },
];

const createGoal = (store, card, goalId, goalTasks) =>
  store.create({
    goalId,
    runId: card.plan.runId,
    title: 'T034 deterministic flow',
    objective: 'Run the goal loop through its strict gates.',
    planCard: card,
    createdBy: LEADER,
    evidenceSource: SOURCE,
    tasks: goalTasks,
  });

const recordEvidence = async (registry, card, evidenceId, taskId) => {
  const time = evidenceTime();
  await registry.recordEvidence({
    evidence: {
      schemaVersion: 1,
      evidenceId,
      runId: card.plan.runId,
      planRevision: card.plan.revision,
      ...(taskId === undefined ? {} : { taskId }),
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
    validator: { identity: 'flow-validator' },
  });
};

const recordReview = async (registry, evidenceId, role, reviewer) => {
  const record = await registry.readRecord(evidenceId, SOURCE);
  await registry.recordReview({
    record,
    role,
    verdict: 'approve',
    reviewer,
    author: LEADER,
  });
};

const recordFinalEvidence = async (registry, card) => {
  for (const evidenceId of ['ev-cleanup', 'ev-post-clean', 'ev-final', 'ev-review']) {
    await recordEvidence(registry, card, evidenceId);
  }
  await recordReview(registry, 'ev-review', 'reviewer', REVIEWER);
  await recordReview(registry, 'ev-review', 'architecture-reviewer', ARCHITECT);
  return {
    cleanupEvidenceId: 'ev-cleanup',
    postCleanupVerificationEvidenceId: 'ev-post-clean',
    finalVerificationEvidenceId: 'ev-final',
    codeReviewEvidenceId: 'ev-review',
    architectureInvariants: [
      {
        invariant: 'The loop only closes through the strict goal gate.',
        source: 'docs/ARCHITECTURE.md',
        implementationEvidenceId: 'ev-final',
        testEvidenceId: 'ev-post-clean',
        reviewEvidenceId: 'ev-review',
      },
    ],
  };
};

const workspace = await mkdtemp(path.join(tmpdir(), 'omd-t034-'));
const projectRoot = path.join(workspace, 'project');
try {
  await mkdir(path.join(projectRoot, 'src'), { recursive: true });
  await writeFile(path.join(projectRoot, 'src', 'app.ts'), 'export const app = true;\n');
  const cardText = await readFile(
    path.resolve(process.cwd(), 'docs/evidence/T028/sample-card.json'),
    'utf8',
  );
  const card = parsePlanCard(JSON.parse(cardText));
  const registry = new EvidenceRegistry({
    root: path.join(projectRoot, '.omd', 'runs', card.plan.runId),
    artifactRoot: projectRoot,
    fs: new NodeEvidenceFs(),
    clock: { now: () => new Date(Date.UTC(2026, 5, 3, 10, tick, 0)) },
  });
  const store = new NodeGoalStore(projectRoot, {
    evidence: registry,
    clock: { now: () => NOW },
  });

  await createGoal(store, card, GOAL_ONE, tasks('parallel'));
  const counter = { active: 0, max: 0 };
  const bridge = new FakeTeamBridge(async ({ task }) => {
    counter.active += 1;
    counter.max = Math.max(counter.max, counter.active);
    await delay(10);
    counter.active -= 1;
    const evidenceId = `ev-${task.id}`;
    await recordEvidence(registry, card, evidenceId, task.id);
    return {
      status: 'completed',
      evidenceIds: [evidenceId],
      summary: `completed ${task.id}`,
    };
  });
  const finalGates = new FakeGoalFinalGates(async () => recordFinalEvidence(registry, card));
  const completed = await new UltragoalLoop({
    store,
    goalId: GOAL_ONE,
    bridge,
    finalGates,
    planCard: card,
    maxParallel: 2,
  }).run();

  out('firstGoalStatus', completed.status);
  out('firstGoalTaskCount', completed.goal.tasks.length);
  out('firstGoalCompletedTasks', completed.goal.completion?.taskEvidence.length);
  out('firstGoalMaxParallel', counter.max);
  out('firstGoalFinalGateCalls', finalGates.calls.length);
  out('firstGoalReviewer', completed.goal.completion?.reviewer.identity);
  out('firstGoalArchitect', completed.goal.completion?.architect.identity);

  await createGoal(store, card, GOAL_TWO, tasks('strict').slice(0, 1));
  const missingEvidence = new FakeTeamBridge(async ({ task }) => ({
    status: 'completed',
    evidenceIds: [`ev-missing-${task.id}`],
    summary: 'claims completion without a ledger record',
  }));
  const strictGates = new FakeGoalFinalGates(async () => recordFinalEvidence(registry, card));
  const strict = await new UltragoalLoop({
    store,
    goalId: GOAL_TWO,
    bridge: missingEvidence,
    finalGates: strictGates,
    planCard: card,
  }).run();

  out('missingEvidenceStatus', strict.status);
  out('missingEvidenceTaskStatus', strict.goal.tasks[0]?.status);
  out('missingEvidenceGoalStatus', strict.goal.status);
  out('missingEvidenceFinalGateCalls', strictGates.calls.length);
} finally {
  await rm(workspace, { recursive: true, force: true });
}
