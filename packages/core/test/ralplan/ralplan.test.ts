import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  NodePlanStore,
  NodeRalplanStore,
  RalplanError,
  createPlan,
  planArtifacts,
  type PlanDraft,
  type RalplanSession,
  type Reviewer,
} from '../../src/index.js';

const PARENT = 'parent-ralplan-session';
const PLAN_ID = 'p-22222222-2222-4222-8222-222222222222';
const RUN_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';

const roots: string[] = [];
let tick = 0;
const at = (): Date => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'omd-ralplan-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const planner: Reviewer = { identity: 'planner-1', sessionId: 'sess-planner-1' };
const architect: Reviewer = { identity: 'architect-1', sessionId: 'sess-architect-1' };
const critic: Reviewer = { identity: 'critic-1', sessionId: 'sess-critic-1' };
const user: Reviewer = { identity: 'user-1', sessionId: 'sess-user-1' };

const draft = (title = 'Review the planning artifact'): PlanDraft => ({
  mode: 'direct',
  title,
  summary: 'Create a durable plan with testable criteria and rollback.',
  affectedPaths: [{ path: 'packages/core/src/ralplan', change: 'Add sequential review state.' }],
  dependencyOrder: ['plan', 'architect', 'critic'],
  acceptanceCriteria: [
    {
      criterion: 'A rejected review requires a revision.',
      verification: 'Run the ralplan test suite',
      kind: 'test',
    },
  ],
  failureAndRollback: 'A failed review leaves the prior plan and receipts intact.',
  risks: [
    { risk: 'A stale review is accepted.', mitigation: 'Bind receipts to revision and digest.' },
  ],
  complexity: 'medium',
  nonGoals: ['Do not implement execution.'],
  assumptions: ['The parent session owns the review.'],
});

const seedPlan = async (root: string, planDraft: PlanDraft = draft()): Promise<void> => {
  const created = createPlan(
    { runId: RUN_ID, projectRoot: root, planId: PLAN_ID, draft: planDraft },
    at(),
  );
  await new NodePlanStore(root).save(created.artifact, created.markdown);
};

const start = async (
  root: string,
  mode: RalplanSession['mode'],
  maxIterations = 5,
): Promise<{ store: NodeRalplanStore; session: RalplanSession }> => {
  await seedPlan(root);
  const receiptIds = Array.from({ length: 8 }, (_, index) => `rvp-test-${String(index)}`);
  let receipt = 0;
  const store = new NodeRalplanStore(root, {
    newSessionId: () => SESSION_ID,
    newReceiptId: () => receiptIds[receipt++] ?? `rvp-test-${String(receipt)}`,
  });
  const session = await store.start(
    PLAN_ID,
    {
      parentSessionId: PARENT,
      mode,
      reviewers: { planner, architect, critic },
      maxIterations,
    },
    at(),
  );
  return { store, session };
};

const review = (
  session: RalplanSession,
  role: 'user-draft' | 'architect' | 'critic' | 'user-final',
  verdict: 'approve' | 'reject' | 'blocked',
  reviewer: Reviewer,
  findings: readonly { severity: 'block' | 'major' | 'minor' | 'info'; message: string }[] = [],
  deliberateReview?: unknown,
): Readonly<Record<string, unknown>> => ({
  iteration: session.currentIteration,
  planRevision: session.plan.plan.revision,
  planSha256: session.plan.plan.sha256,
  role,
  verdict,
  reviewer,
  findings,
  ...(deliberateReview === undefined ? {} : { deliberateReview }),
});

const record = async (
  store: NodeRalplanStore,
  session: RalplanSession,
  role: 'user-draft' | 'architect' | 'critic' | 'user-final',
  verdict: 'approve' | 'reject' | 'blocked',
  reviewer: Reviewer,
  findings: readonly { severity: 'block' | 'major' | 'minor' | 'info'; message: string }[] = [],
  deliberateReview?: unknown,
): Promise<RalplanSession> => {
  const result = await store.recordReview(
    PLAN_ID,
    review(session, role, verdict, reviewer, findings, deliberateReview),
    at(),
  );
  return result.session;
};

const expandedReview = {
  preMortem: [
    { scenario: 'The plan omits a migration path.', mitigation: 'Add a staged migration.' },
    { scenario: 'The review misses a failure mode.', mitigation: 'Require a failure matrix.' },
    { scenario: 'The test plan is too narrow.', mitigation: 'Add unit and integration checks.' },
  ],
  architecture: 'Keep planning state in the adapter and pure transitions in the core.',
  observability: 'Record every receipt and iteration digest under the plan directory.',
  testMatrix: [
    { level: 'unit', check: 'Reject stale receipt revisions.' },
    { level: 'integration', check: 'Revise and review the same plan.' },
  ],
} as const;

const expectRalplanError = async (
  action: () => Promise<unknown>,
  code: RalplanError['code'],
): Promise<void> => {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(RalplanError);
    expect((error as RalplanError).code).toBe(code);
    return;
  }
  throw new Error(`expected RalplanError ${code}`);
};

describe('ralplan', () => {
  it('runs advisory architect then critic approvals and never authorizes execution', async () => {
    const root = await tempRoot();
    const { store, session } = await start(root, 'advisory');
    expect(session.status).toBe('architect-review');
    expect(session.executionAuthorized).toBe(false);

    let current = await record(store, session, 'architect', 'approve', architect);
    expect(current.status).toBe('critic-review');
    current = await record(store, current, 'critic', 'approve', critic);
    expect(current.status).toBe('planned');
    expect(current.executionAuthorized).toBe(false);
    expect(current.handoff).toBeUndefined();
    expect(current.iterations[0]?.architect?.verdict).toBe('approve');
    expect(current.iterations[0]?.critic?.verdict).toBe('approve');

    const loaded = await store.load(PLAN_ID);
    expect(loaded).toEqual(current);
    const files = await readdir(
      path.join(root, '.omd', 'plans', PLAN_ID, 'ralplan', 'iterations', '001'),
    );
    expect(files.sort()).toEqual(['architect.json', 'critic.json', 'plan.json', 'plan.md']);
  });

  it('requires a revision after critic rejection and rejects stale receipts', async () => {
    const root = await tempRoot();
    const { store, session } = await start(root, 'advisory');
    const architectSession = await record(store, session, 'architect', 'approve', architect);
    const rejected = await record(store, architectSession, 'critic', 'reject', critic, [
      { severity: 'major', message: 'Rollback omits the partially written snapshot.' },
    ]);
    expect(rejected.status).toBe('revision-required');
    expect(rejected.executionAuthorized).toBe(false);
    expect(rejected.handoff).toBeUndefined();

    const revised = await store.revise(PLAN_ID, draft('Revise the planning artifact'), at());
    expect(revised.status).toBe('architect-review');
    expect(revised.currentIteration).toBe(2);
    expect(revised.plan.plan.revision).toBe(1);
    expect(revised.iterations[0]?.critic?.verdict).toBe('reject');
    expect(revised.iterations[1]?.architect).toBeUndefined();

    await expectRalplanError(
      () => store.recordReview(PLAN_ID, review(rejected, 'architect', 'approve', architect), at()),
      'stale-receipt',
    );

    let current = await record(store, revised, 'architect', 'approve', architect);
    current = await record(store, current, 'critic', 'approve', critic);
    expect(current.status).toBe('planned');
    expect(current.currentIteration).toBe(2);
    expect(current.iterations).toHaveLength(2);
    expect(
      (await readdir(path.join(root, '.omd', 'plans', PLAN_ID, 'ralplan', 'iterations'))).sort(),
    ).toEqual(['001', '002']);
  });

  it('supports interactive draft and final user approval', async () => {
    const root = await tempRoot();
    const { store, session } = await start(root, 'interactive');
    expect(session.status).toBe('draft-review');
    let current = await record(store, session, 'user-draft', 'approve', user);
    expect(current.status).toBe('architect-review');
    current = await record(store, current, 'architect', 'approve', architect);
    current = await record(store, current, 'critic', 'approve', critic);
    expect(current.status).toBe('awaiting-final');
    expect(current.executionAuthorized).toBe(false);
    current = await record(store, current, 'user-final', 'approve', user);
    expect(current.status).toBe('approved');
    expect(current.executionAuthorized).toBe(true);
    expect(current.handoff?.userReceiptId).toBe(current.iterations[0]?.userFinal?.receiptId);
  });

  it('requires expanded deliberate review evidence', async () => {
    const root = await tempRoot();
    const { store, session } = await start(root, 'deliberate');
    await expectRalplanError(
      () => record(store, session, 'architect', 'approve', architect),
      'invalid-input',
    );
    let current = await record(
      store,
      session,
      'architect',
      'approve',
      architect,
      [],
      expandedReview,
    );
    await expectRalplanError(
      () => record(store, current, 'critic', 'approve', critic),
      'invalid-input',
    );
    current = await record(store, current, 'critic', 'approve', critic, [], expandedReview);
    expect(current.status).toBe('approved');
    expect(current.iterations[0]?.architect?.deliberateReview?.preMortem).toHaveLength(3);
  });

  it('rejects self review, wrong reviewer roles and missing findings', async () => {
    const root = await tempRoot();
    const { store, session } = await start(root, 'advisory');
    await expectRalplanError(
      () => record(store, session, 'architect', 'approve', planner),
      'self-approval',
    );
    await expectRalplanError(
      () => record(store, session, 'architect', 'approve', critic),
      'reviewer-mismatch',
    );
    await expectRalplanError(
      () => record(store, session, 'architect', 'reject', architect),
      'invalid-input',
    );

    const duplicateRoot = await tempRoot();
    await seedPlan(duplicateRoot);
    const duplicateStore = new NodeRalplanStore(duplicateRoot);
    await expectRalplanError(
      () =>
        duplicateStore.start(
          PLAN_ID,
          {
            parentSessionId: PARENT,
            mode: 'advisory',
            reviewers: { planner, architect: { ...architect, identity: planner.identity }, critic },
          },
          at(),
        ),
      'self-approval',
    );
  });

  it('stops at the iteration cap without a handoff', async () => {
    const root = await tempRoot();
    const { store, session } = await start(root, 'advisory', 1);
    const blocked = await record(store, session, 'architect', 'reject', architect, [
      { severity: 'block', message: 'The plan has no migration path.' },
    ]);
    expect(blocked.status).toBe('blocked');
    expect(blocked.blockedReason).toBe('iteration-cap');
    expect(blocked.handoff).toBeUndefined();
    await expectRalplanError(
      () => store.revise(PLAN_ID, draft('Too late'), at()),
      'invalid-transition',
    );
  });

  it('rejects a changed root plan and keeps source files untouched', async () => {
    const root = await tempRoot();
    const source = path.join(root, 'src', 'app.ts');
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(source, 'export const value = 1;\n');
    const { store, session } = await start(root, 'advisory');
    const artifacts = planArtifacts(root, PLAN_ID);
    await writeFile(artifacts.markdownPath, 'changed plan');
    await expectRalplanError(
      () => store.recordReview(PLAN_ID, review(session, 'architect', 'approve', architect), at()),
      'state-invalid',
    );
    expect(await readFile(source, 'utf8')).toBe('export const value = 1;\n');
  });

  it('blocks at the role that reported a blocking finding', async () => {
    const root = await tempRoot();
    const first = await start(root, 'advisory');
    const afterArchitect = await record(
      first.store,
      first.session,
      'architect',
      'approve',
      architect,
    );
    const blocked = await record(first.store, afterArchitect, 'critic', 'blocked', critic, [
      { severity: 'block', message: 'The plan changes a protected API.' },
    ]);
    expect(blocked.status).toBe('blocked');
    expect(blocked.blockedReason).toBe('critic');
    expect(blocked.executionAuthorized).toBe(false);
    await expectRalplanError(
      () => record(first.store, blocked, 'critic', 'approve', critic),
      'invalid-transition',
    );

    const architectRoot = await tempRoot();
    const second = await start(architectRoot, 'deliberate');
    const architectBlocked = await record(
      second.store,
      second.session,
      'architect',
      'blocked',
      architect,
      [{ severity: 'block', message: 'The design has no rollback path.' }],
      expandedReview,
    );
    expect(architectBlocked.blockedReason).toBe('architect');
    expect(architectBlocked.executionAuthorized).toBe(false);
  });

  it('rejects tampered review receipts and plan snapshots', async () => {
    const root = await tempRoot();
    const first = await start(root, 'advisory');
    const session = await record(first.store, first.session, 'architect', 'approve', architect);
    await record(first.store, session, 'critic', 'approve', critic);
    const receiptPath = path.join(
      root,
      '.omd',
      'plans',
      PLAN_ID,
      'ralplan',
      'iterations',
      '001',
      'critic.json',
    );
    await writeFile(receiptPath, '{"tampered":true}\n');
    await expectRalplanError(() => first.store.load(PLAN_ID), 'state-invalid');

    const snapshotRoot = await tempRoot();
    const second = await start(snapshotRoot, 'advisory');
    const snapshotPath = path.join(
      snapshotRoot,
      '.omd',
      'plans',
      PLAN_ID,
      'ralplan',
      'iterations',
      '001',
      'plan.md',
    );
    await writeFile(snapshotPath, `${await readFile(snapshotPath, 'utf8')}tampered`);
    await expectRalplanError(() => second.store.load(PLAN_ID), 'state-invalid');

    const sessionRoot = await tempRoot();
    const third = await start(sessionRoot, 'interactive');
    expect(third.session.status).toBe('draft-review');
    const sessionPath = path.join(sessionRoot, '.omd', 'plans', PLAN_ID, 'ralplan', 'session.json');
    const raw = JSON.parse(await readFile(sessionPath, 'utf8')) as {
      status: string;
      iterations: { status: string }[];
    };
    const firstIteration = raw.iterations[0];
    if (firstIteration === undefined) throw new Error('expected an initial iteration');
    raw.status = 'architect-review';
    firstIteration.status = 'architect-review';
    await writeFile(sessionPath, `${JSON.stringify(raw)}\n`);
    await expectRalplanError(() => third.store.load(PLAN_ID), 'state-invalid');
  });

  it('rejects a ralplan directory junction outside the project', async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await seedPlan(root);
    const planDirectory = path.join(root, '.omd', 'plans', PLAN_ID);
    await symlink(
      outside,
      path.join(planDirectory, 'ralplan'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const store = new NodeRalplanStore(root);
    await expectRalplanError(
      () =>
        store.start(
          PLAN_ID,
          {
            parentSessionId: PARENT,
            mode: 'advisory',
            reviewers: { planner, architect, critic },
          },
          at(),
        ),
      'state-invalid',
    );
    expect(await readdir(outside)).toEqual([]);
  });

  it('rejects a write into a missing project root', async () => {
    const root = path.join(await tempRoot(), 'missing-project');
    const store = new NodeRalplanStore(root);
    await expectRalplanError(
      () =>
        store.start(
          PLAN_ID,
          {
            parentSessionId: PARENT,
            mode: 'advisory',
            reviewers: { planner, architect, critic },
          },
          at(),
        ),
      'state-invalid',
    );
    await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
