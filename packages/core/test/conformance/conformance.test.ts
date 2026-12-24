import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  NodePlanCardStore,
  NodePlanStore,
  NodeRalplanStore,
  NodeResearchStore,
  PlanningConformanceError,
  authorizePlanExecution,
  buildPlanCard,
  createPlan,
  createResearch,
  parsePlanCard,
  renderPlanCard,
  type PlanDraft,
  type RalplanSession,
  type Reviewer,
} from '../../src/index.js';

const PARENT = 'parent-conformance-session';
const PLAN_ID = 'p-33333333-3333-4333-8333-333333333333';
const OTHER_PLAN_ID = 'p-44444444-4444-4444-8444-444444444444';
const RUN_ID = '55555555-5555-4555-8555-555555555555';
const SESSION_ID = '66666666-6666-4666-8666-666666666666';
const RESEARCH_ID = '77777777-7777-4777-8777-777777777777';

const roots: string[] = [];
let tick = 0;
const at = (): Date => new Date(Date.UTC(2026, 3, 1, 0, 0, tick++));

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'omd-conformance-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const planner: Reviewer = { identity: 'planner-card', sessionId: 'sess-planner-card' };
const architect: Reviewer = { identity: 'architect-card', sessionId: 'sess-architect-card' };
const critic: Reviewer = { identity: 'critic-card', sessionId: 'sess-critic-card' };
const user: Reviewer = { identity: 'user-card', sessionId: 'sess-user-card' };

const reviewDraft = (overrides: Partial<PlanDraft> = {}): PlanDraft => ({
  mode: 'review',
  title: 'Review the planning card gate',
  summary: 'Present the plan, independent receipts and branch policy as one card.',
  affectedPaths: [
    { path: 'packages/core/src/conformance', change: 'Add the plan card engine.' },
    { path: 'packages/core/test/conformance', change: 'Exercise the approval gate.' },
  ],
  dependencyOrder: ['plan', 'architect', 'critic', 'branch policy'],
  acceptanceCriteria: [
    {
      criterion: 'A missing independent review blocks execution.',
      verification: 'Run the conformance suite',
      kind: 'test',
    },
  ],
  failureAndRollback: 'A failed card leaves the plan bytes and receipts unchanged.',
  risks: [
    {
      risk: 'A stale receipt is shown as approved.',
      mitigation: 'Reload the session and bind every receipt to the plan digest.',
    },
  ],
  complexity: 'medium',
  nonGoals: ['Do not execute the plan.'],
  assumptions: ['The parent session owns the review.'],
  ...overrides,
});

const expandedReview = {
  preMortem: [
    { scenario: 'The card trusts a stale receipt.', mitigation: 'Reload the full session.' },
    { scenario: 'The branch policy allows the base.', mitigation: 'Reject a base branch match.' },
    { scenario: 'Research text grants permission.', mitigation: 'Never read permission from it.' },
  ],
  architecture: 'Render a derived card from validated plan and review state.',
  observability: 'Expose receipt hashes and the exact plan digest.',
  testMatrix: [
    { level: 'unit', check: 'Reject a missing review and unsafe branch.' },
    { level: 'integration', check: 'Build an approved card from real stores.' },
  ],
};

const seedPlan = async (
  root: string,
  planId = PLAN_ID,
  draft: PlanDraft = reviewDraft(),
): Promise<string> => {
  const created = createPlan({ runId: RUN_ID, projectRoot: root, planId, draft }, at());
  await new NodePlanStore(root).save(created.artifact, created.markdown);
  return planId;
};

const startSession = async (
  root: string,
  mode: RalplanSession['mode'],
  planId = PLAN_ID,
): Promise<{ store: NodeRalplanStore; session: RalplanSession }> => {
  let receipt = 0;
  const store = new NodeRalplanStore(root, {
    newSessionId: () => SESSION_ID,
    newReceiptId: () => `rvp-card-${String(receipt++)}`,
  });
  const session = await store.start(
    planId,
    {
      parentSessionId: PARENT,
      mode,
      reviewers: { planner, architect, critic },
    },
    at(),
  );
  return { store, session };
};

const record = async (
  store: NodeRalplanStore,
  session: RalplanSession,
  role: 'user-draft' | 'architect' | 'critic' | 'user-final',
  reviewer: Reviewer,
  deliberateReview?: unknown,
): Promise<RalplanSession> => {
  const result = await store.recordReview(
    PLAN_ID,
    {
      iteration: session.currentIteration,
      planRevision: session.plan.plan.revision,
      planSha256: session.plan.plan.sha256,
      role,
      verdict: 'approve',
      reviewer,
      findings: [],
      ...(deliberateReview === undefined ? {} : { deliberateReview }),
    },
    at(),
  );
  return result.session;
};

const approvedSession = async (
  root: string,
): Promise<{ store: NodeRalplanStore; session: RalplanSession }> => {
  await seedPlan(root);
  const started = await startSession(root, 'deliberate');
  let session = await record(
    started.store,
    started.session,
    'architect',
    architect,
    expandedReview,
  );
  session = await record(started.store, session, 'critic', critic, expandedReview);
  expect(session.status).toBe('approved');
  return { store: started.store, session };
};

const researchInput = (handoffTarget: 'plan' | 'ralplan') => ({
  question: 'Which planning gate should consume the research?',
  sources: [
    {
      id: 'src-factory-plan',
      kind: 'official-docs' as const,
      title: 'Factory planning guidance',
      url: 'https://docs.factory.ai/planning',
      publisher: 'Factory',
      publishedAt: '2020-01-01T00:00:00.000Z',
      accessedAt: '2026-03-01T00:00:00.000Z',
      contentSha256: 'a'.repeat(64),
      quote: 'A plan is reviewed before implementation.',
    },
  ],
  findings: [
    {
      id: 'fnd-plan',
      statement: 'Planning evidence is separate from execution authority.',
      citations: ['src-factory-plan'],
      confidence: 'high' as const,
    },
  ],
  recommendation: {
    text: 'Consume the research as evidence and keep execution separately gated.',
    citations: ['src-factory-plan'],
    confidence: 'high' as const,
  },
  limitations: ['Only public documentation was inspected.'],
  handoffTarget,
});

const expectConformanceError = (
  action: () => unknown,
  code: PlanningConformanceError['code'],
): void => {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(PlanningConformanceError);
    expect((error as PlanningConformanceError).code).toBe(code);
    return;
  }
  throw new Error(`expected PlanningConformanceError ${code}`);
};

const expectConformanceErrorAsync = async (
  action: () => Promise<unknown>,
  code: PlanningConformanceError['code'],
): Promise<void> => {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(PlanningConformanceError);
    expect((error as PlanningConformanceError).code).toBe(code);
    return;
  }
  throw new Error(`expected PlanningConformanceError ${code}`);
};

describe('planning conformance', () => {
  it('builds an approved card with independent receipts and a protected branch policy', async () => {
    const root = await tempRoot();
    await approvedSession(root);
    const store = new NodePlanCardStore(root);
    const card = await store.build(PLAN_ID, { branchPolicy: { baseBranch: 'main' } });

    expect(card.plan.planId).toBe(PLAN_ID);
    expect(card.plan.revision).toBe(0);
    expect(card.plan.reviewRequired).toBe(true);
    expect(card.review.state).toBe('approved');
    expect(card.review.receipts.map((receipt) => receipt.role)).toEqual(['architect', 'critic']);
    expect(card.review.receipts.every((receipt) => receipt.verdict === 'approve')).toBe(true);
    expect(card.gate.approved).toBe(true);
    expect(card.gate.executionAuthorized).toBe(true);
    expect(card.gate.blockers).toEqual([]);
    expect(card.branch).toEqual({
      baseBranch: 'main',
      executionBranch: `omd/${PLAN_ID}`,
      worktreeRequired: true,
      pushAllowed: false,
    });

    const authorization = authorizePlanExecution(card);
    expect(authorization).toMatchObject({
      planId: PLAN_ID,
      planRevision: 0,
      planSha256: card.plan.sha256,
      baseBranch: 'main',
      executionBranch: `omd/${PLAN_ID}`,
      worktreeRequired: true,
      pushAllowed: false,
      cardSha256: card.cardSha256,
    });

    const markdown = renderPlanCard(card);
    expect(markdown).toContain('# Plan Review Card: Review the planning card gate');
    expect(markdown).toContain('## Dependency order');
    expect(markdown).toContain('## Failure and rollback');
    expect(markdown).toContain('- Review state: approved');
    expect(markdown).toContain('### architect');
    expect(markdown).toContain('### critic');
    expect(markdown).toContain(`- Execution branch: \`omd/${PLAN_ID}\``);
    expect(markdown).toContain('Push allowed: no');
    expect(parsePlanCard(card)).toEqual(card);
  });

  it('carries both interactive user gates and independent review receipts', async () => {
    const root = await tempRoot();
    await seedPlan(root);
    const started = await startSession(root, 'interactive');
    let session = await record(started.store, started.session, 'user-draft', user);
    session = await record(started.store, session, 'architect', architect);
    session = await record(started.store, session, 'critic', critic);
    session = await record(started.store, session, 'user-final', user);
    expect(session.status).toBe('approved');

    const card = await new NodePlanCardStore(root).build(PLAN_ID, {
      branchPolicy: { baseBranch: 'main' },
    });
    expect(card.review.state).toBe('approved');
    expect(card.review.receipts.map((receipt) => receipt.role)).toEqual([
      'user-draft',
      'architect',
      'critic',
      'user-final',
    ]);
    expect(card.review.receipts.every((receipt) => receipt.verdict === 'approve')).toBe(true);
    expect(authorizePlanExecution(card).executionBranch).toBe(`omd/${PLAN_ID}`);
  });

  it('blocks a review plan without independent approval and rejects authorization', async () => {
    const root = await tempRoot();
    await seedPlan(root);
    const store = new NodePlanCardStore(root);
    const card = await store.build(PLAN_ID, { branchPolicy: { baseBranch: 'main' } });

    expect(card.review.state).toBe('missing');
    expect(card.review.required).toBe(true);
    expect(card.review.receipts).toEqual([]);
    expect(card.gate.approved).toBe(false);
    expect(card.gate.executionAuthorized).toBe(false);
    expect(card.gate.blockers).toEqual(['independent review is missing']);
    expectConformanceError(() => authorizePlanExecution(card), 'approval-missing');
  });

  it('blocks a pending or advisory review and never treats research as approval', async () => {
    const pendingRoot = await tempRoot();
    await seedPlan(pendingRoot);
    const pending = await startSession(pendingRoot, 'deliberate');
    await record(pending.store, pending.session, 'architect', architect, expandedReview);
    const pendingCard = await new NodePlanCardStore(pendingRoot).build(PLAN_ID, {
      branchPolicy: { baseBranch: 'main' },
    });
    expect(pendingCard.review.state).toBe('pending');
    expect(pendingCard.gate.blockers).toEqual(['independent review is not complete']);
    expectConformanceError(() => authorizePlanExecution(pendingCard), 'approval-missing');

    const advisoryRoot = await tempRoot();
    await seedPlan(advisoryRoot);
    const advisory = await startSession(advisoryRoot, 'advisory');
    let session = await record(advisory.store, advisory.session, 'architect', architect);
    session = await record(advisory.store, session, 'critic', critic);
    expect(session.status).toBe('planned');
    const advisoryCard = await new NodePlanCardStore(advisoryRoot).build(PLAN_ID, {
      branchPolicy: { baseBranch: 'main' },
    });
    expect(advisoryCard.review.state).toBe('advisory');
    expect(advisoryCard.gate.approved).toBe(false);
    expect(advisoryCard.gate.blockers).toEqual(['an advisory review never authorizes execution']);
  });

  it('attaches research evidence and reports stale sources without granting authority', async () => {
    const root = await tempRoot();
    await approvedSession(root);
    const research = createResearch(
      researchInput('ralplan'),
      new Date('2026-03-01T00:00:00.000Z'),
      () => RESEARCH_ID,
    );
    await new NodeResearchStore(root).save(research.artifact, research.markdown);
    const card = await new NodePlanCardStore(root).build(PLAN_ID, {
      researchId: RESEARCH_ID,
      branchPolicy: { baseBranch: 'main' },
    });
    expect(card.research).toMatchObject({
      researchId: RESEARCH_ID,
      handoffTarget: 'ralplan',
      evidenceSha256: research.artifact.markdownSha256,
      staleSourceIds: ['src-factory-plan'],
    });
    expect(card.gate.approved).toBe(true);
    expect(card.gate.warnings).toContain('Research evidence includes stale sources.');
    expect(renderPlanCard(card)).toContain(
      '- Research is evidence only; it does not authorize execution.',
    );
  });

  it('rejects a research handoff that targets the wrong planning surface', async () => {
    const root = await tempRoot();
    await approvedSession(root);
    const research = createResearch(
      researchInput('plan'),
      new Date('2026-03-01T00:00:00.000Z'),
      () => RESEARCH_ID,
    );
    await new NodeResearchStore(root).save(research.artifact, research.markdown);
    await expectConformanceErrorAsync(
      () =>
        new NodePlanCardStore(root).build(PLAN_ID, {
          researchId: RESEARCH_ID,
          branchPolicy: { baseBranch: 'main' },
        }),
      'research-mismatch',
    );
  });

  it('rejects unsafe branch policies and never permits push', async () => {
    const root = await tempRoot();
    await seedPlan(root);
    const store = new NodePlanCardStore(root);

    await expectConformanceErrorAsync(
      () => store.build(PLAN_ID, { branchPolicy: { baseBranch: 'main', executionBranch: 'main' } }),
      'branch-invalid',
    );
    await expectConformanceErrorAsync(
      () =>
        store.build(PLAN_ID, {
          branchPolicy: {
            baseBranch: 'main',
            executionBranch: 'omd/feature',
            protectedBranches: ['omd/feature'],
          },
        }),
      'branch-invalid',
    );
    await expectConformanceErrorAsync(
      () =>
        store.build(PLAN_ID, {
          branchPolicy: { baseBranch: 'main', executionBranch: 'feature/no-prefix' },
        }),
      'branch-invalid',
    );
  });

  it('rejects a plan/card mismatch and a tampered card', async () => {
    const root = await tempRoot();
    await seedPlan(root);
    const otherRoot = await tempRoot();
    await seedPlan(otherRoot, OTHER_PLAN_ID);
    const other = await startSession(otherRoot, 'advisory', OTHER_PLAN_ID);
    const document = await new NodePlanStore(root).loadDocument(PLAN_ID);

    expectConformanceError(
      () =>
        buildPlanCard({
          plan: document.artifact,
          planMarkdown: document.markdown,
          ralplan: other.session,
          branchPolicy: { baseBranch: 'main' },
        }),
      'state-invalid',
    );

    const card = await new NodePlanCardStore(root).build(PLAN_ID, {
      branchPolicy: { baseBranch: 'main' },
    });
    expectConformanceError(
      () => parsePlanCard({ ...card, gate: { ...card.gate, approved: true, blockers: [] } }),
      'state-invalid',
    );
    expectConformanceError(
      () => parsePlanCard({ ...card, plan: { ...card.plan, title: 'Tampered title' } }),
      'state-invalid',
    );
  });

  it('does not create a project root or edit a sentinel source file', async () => {
    const root = await tempRoot();
    const source = path.join(root, 'src', 'app.ts');
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(source, 'export const value = 1;\n');
    await seedPlan(root);
    const missingRoot = path.join(root, 'missing-project');
    await expectConformanceErrorAsync(
      () =>
        new NodePlanCardStore(missingRoot).build(PLAN_ID, {
          branchPolicy: { baseBranch: 'main' },
        }),
      'state-invalid',
    );
    expect(await readFile(source, 'utf8')).toBe('export const value = 1;\n');
  });
});
