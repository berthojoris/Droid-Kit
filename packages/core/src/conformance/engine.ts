import { z } from 'zod';

import { parsePlanArtifact, type PlanArtifact } from '../planning/index.js';
import {
  parseRalplanSession,
  type RalplanIteration,
  type RalplanSession,
} from '../ralplan/index.js';
import { parseResearchArtifact, type ResearchArtifact } from '../research/index.js';
import { canonicalJson, sha256Hex } from '../state/canonical.js';

import { PlanningConformanceError } from './errors.js';
import {
  planCardSchema,
  planningBranchPolicySchema,
  planExecutionAuthorizationSchema,
  type PlanCard,
  type PlanCardBranch,
  type PlanCardGate,
  type PlanCardResearch,
  type PlanCardReview,
  type PlanCardReviewState,
  type PlanExecutionAuthorization,
  type PlanningBranchPolicy,
} from './types.js';

const MAX_PLAN_MARKDOWN_BYTES = 8 * 1024 * 1024;

const invalid = (message: string): never => {
  throw new PlanningConformanceError('invalid-input', message);
};

const stateInvalid = (message: string): never => {
  throw new PlanningConformanceError('state-invalid', message);
};

const branchInvalid = (message: string): never => {
  throw new PlanningConformanceError('branch-invalid', message);
};

const researchMismatch = (message: string): never => {
  throw new PlanningConformanceError('research-mismatch', message);
};

const buildInputSchema = z.strictObject({
  plan: z.unknown(),
  planMarkdown: z.string().min(1).max(MAX_PLAN_MARKDOWN_BYTES),
  ralplan: z.unknown().optional(),
  research: z.unknown().optional(),
  branchPolicy: z.unknown(),
});

const parsePlan = (raw: unknown): PlanArtifact => {
  try {
    return parsePlanArtifact(raw);
  } catch {
    return invalid('plan artifact is invalid');
  }
};

const parseRalplan = (raw: unknown): RalplanSession => {
  try {
    return parseRalplanSession(raw);
  } catch {
    return invalid('ralplan session is invalid');
  }
};

const parseResearch = (raw: unknown): ResearchArtifact => {
  try {
    return parseResearchArtifact(raw);
  } catch {
    return invalid('research artifact is invalid');
  }
};

const resolveBranch = (rawPolicy: unknown, planId: string): PlanCardBranch => {
  const parsed = planningBranchPolicySchema.safeParse(rawPolicy);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; ');
    return branchInvalid(details);
  }
  const policy: PlanningBranchPolicy = parsed.data;
  const executionBranch = policy.executionBranch ?? `omd/${planId}`;
  const protectedBranches = new Set(policy.protectedBranches.map((branch) => branch.toLowerCase()));
  if (executionBranch.toLowerCase() === policy.baseBranch.toLowerCase()) {
    return branchInvalid('execution branch must differ from the base branch');
  }
  if (!executionBranch.startsWith('omd/')) {
    return branchInvalid('execution branch must use the omd/ prefix');
  }
  if (protectedBranches.has(executionBranch.toLowerCase())) {
    return branchInvalid('execution branch must not be a protected branch');
  }
  return {
    baseBranch: policy.baseBranch,
    executionBranch,
    worktreeRequired: true,
    pushAllowed: false,
  };
};

const assertPlanBytes = (plan: PlanArtifact, markdown: string): void => {
  if (sha256Hex(markdown) !== plan.plan.sha256) {
    return invalid('plan Markdown does not match the recorded digest');
  }
};

const assertRalplanMatchesPlan = (session: RalplanSession, plan: PlanArtifact): void => {
  if (
    session.planId !== plan.plan.planId ||
    session.runId !== plan.plan.runId ||
    session.plan.plan.revision !== plan.plan.revision ||
    session.plan.plan.sha256 !== plan.plan.sha256 ||
    session.plan.plan.path !== plan.plan.path ||
    session.plan.plan.status !== plan.plan.status ||
    session.plan.plan.runId !== plan.plan.runId
  ) {
    stateInvalid('ralplan session does not bind the reviewed plan');
  }
  if (session.status === 'approved' && session.mode === 'advisory') {
    stateInvalid('an advisory ralplan cannot authorize execution');
  }
  if (session.status === 'planned' && session.mode !== 'advisory') {
    stateInvalid('only an advisory ralplan can end in planned');
  }
};

const reviewState = (
  plan: PlanArtifact,
  session: RalplanSession | undefined,
): PlanCardReviewState => {
  if (session === undefined) return plan.mode === 'review' ? 'missing' : 'not-required';
  switch (session.status) {
    case 'approved':
      return 'approved';
    case 'planned':
      return 'advisory';
    case 'blocked':
      return 'blocked';
    case 'revision-required':
      return 'revision-required';
    case 'draft-review':
    case 'architect-review':
    case 'critic-review':
    case 'awaiting-final':
      return 'pending';
  }
  return stateInvalid('ralplan status is not recognised');
};

const cardReceipts = (iteration: RalplanIteration): PlanCardReview['receipts'] => {
  const entries = [
    ['user-draft', iteration.userDraft],
    ['architect', iteration.architect],
    ['critic', iteration.critic],
    ['user-final', iteration.userFinal],
  ] as const;
  return entries.flatMap(([role, receipt]) =>
    receipt === undefined
      ? []
      : [
          {
            role,
            verdict: receipt.verdict,
            reviewerIdentity: receipt.reviewer.identity,
            ...(receipt.reviewer.sessionId === undefined
              ? {}
              : { reviewerSessionId: receipt.reviewer.sessionId }),
            receiptSha256: receipt.receiptSha256,
            reviewedAt: receipt.reviewedAt,
            findings: receipt.findings.map((finding) => ({
              severity: finding.severity,
              message: finding.message,
            })),
          },
        ],
  );
};

const buildReview = (plan: PlanArtifact, session: RalplanSession | undefined): PlanCardReview => {
  const state = reviewState(plan, session);
  if (session === undefined) {
    return { required: plan.mode === 'review', state, receipts: [] };
  }
  const iteration = session.iterations[session.currentIteration - 1];
  if (iteration === undefined) return stateInvalid('ralplan current iteration is missing');
  return {
    required: true,
    state,
    sessionId: session.sessionId,
    mode: session.mode,
    iteration: iteration.index,
    receipts: cardReceipts(iteration),
  };
};

const buildResearch = (
  plan: PlanArtifact,
  session: RalplanSession | undefined,
  research: ResearchArtifact | undefined,
): PlanCardResearch | undefined => {
  if (research === undefined) return undefined;
  const expectedTarget = plan.mode === 'review' || session !== undefined ? 'ralplan' : 'plan';
  if (research.handoff.target !== expectedTarget) {
    return researchMismatch(
      `research handoff target must be ${expectedTarget} for this plan review`,
    );
  }
  return {
    researchId: research.researchId,
    handoffTarget: research.handoff.target,
    evidenceSha256: research.handoff.evidenceSha256,
    staleSourceIds: research.freshness.staleSourceIds,
    undatedSourceIds: research.freshness.undatedSourceIds,
  };
};

const buildGate = (
  plan: PlanArtifact,
  review: PlanCardReview,
  session: RalplanSession | undefined,
  research: ResearchArtifact | undefined,
): PlanCardGate => {
  let blocker: string | undefined;
  if (review.state === 'missing') blocker = 'independent review is missing';
  if (review.state === 'pending') blocker = 'independent review is not complete';
  if (review.state === 'blocked') {
    blocker = `independent review is blocked${session?.blockedReason === undefined ? '' : ` (${session.blockedReason})`}`;
  }
  if (review.state === 'revision-required') {
    blocker = 'independent review requires a plan revision';
  }
  if (review.state === 'advisory') {
    blocker = 'an advisory review never authorizes execution';
  }
  const approved = blocker === undefined;
  const warnings: string[] = [];
  if (review.state === 'not-required') {
    warnings.push('No independent review is required for a direct or interview plan.');
  }
  if (research !== undefined && research.freshness.staleSourceIds.length > 0) {
    warnings.push('Research evidence includes stale sources.');
  }
  if (research !== undefined && research.freshness.undatedSourceIds.length > 0) {
    warnings.push('Research evidence includes sources without a publication date.');
  }
  return {
    approved,
    executionAuthorized: approved,
    blockers: blocker === undefined ? [] : [blocker],
    warnings,
  };
};

export const buildPlanSummary = (plan: PlanArtifact): PlanCard['plan'] => ({
  planId: plan.plan.planId,
  runId: plan.plan.runId,
  revision: plan.plan.revision,
  sha256: plan.plan.sha256,
  title: plan.title,
  summary: plan.summary,
  mode: plan.mode,
  status: plan.plan.status,
  reviewRequired: plan.reviewRequired,
  affectedPaths: plan.affectedPaths,
  dependencyOrder: plan.dependencyOrder,
  acceptanceCriteria: plan.acceptanceCriteria.map((criterion) => ({
    criterion: criterion.criterion,
    verification: criterion.verification,
    kind: criterion.kind,
  })),
  risks: plan.risks,
  failureAndRollback: plan.failureAndRollback,
  complexity: plan.complexity,
  nonGoals: plan.nonGoals,
  assumptions: plan.assumptions,
});

export const parsePlanCard = (raw: unknown): PlanCard => {
  const parsed = planCardSchema.safeParse(raw);
  if (!parsed.success) {
    throw new PlanningConformanceError('state-invalid', 'plan card is invalid');
  }
  const { cardSha256, ...body } = parsed.data;
  if (sha256Hex(canonicalJson(body)) !== cardSha256) {
    throw new PlanningConformanceError('state-invalid', 'plan card digest does not match');
  }
  return parsed.data;
};

export const buildPlanCard = (rawInput: unknown): PlanCard => {
  const parsed = buildInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; ');
    return invalid(details);
  }
  const input = parsed.data;
  const plan = parsePlan(input.plan);
  if (plan.plan.status !== 'draft') {
    stateInvalid('only a draft plan can be reviewed');
  }
  assertPlanBytes(plan, input.planMarkdown);
  const session = input.ralplan === undefined ? undefined : parseRalplan(input.ralplan);
  if (session !== undefined) assertRalplanMatchesPlan(session, plan);
  const research = input.research === undefined ? undefined : parseResearch(input.research);
  const branch = resolveBranch(input.branchPolicy, plan.plan.planId);
  const review = buildReview(plan, session);
  const researchCard = buildResearch(plan, session, research);
  const gate = buildGate(plan, review, session, research);
  const body = {
    schemaVersion: 1 as const,
    plan: buildPlanSummary(plan),
    review,
    ...(researchCard === undefined ? {} : { research: researchCard }),
    branch,
    gate,
  };
  const card = { ...body, cardSha256: sha256Hex(canonicalJson(body)) };
  return parsePlanCard(card);
};

export const authorizePlanExecution = (rawCard: unknown): PlanExecutionAuthorization => {
  const card = parsePlanCard(rawCard);
  if (!card.gate.approved || !card.gate.executionAuthorized) {
    throw new PlanningConformanceError(
      'approval-missing',
      card.gate.blockers[0] ?? 'plan review is not approved',
    );
  }
  return planExecutionAuthorizationSchema.parse({
    planId: card.plan.planId,
    planRevision: card.plan.revision,
    planSha256: card.plan.sha256,
    baseBranch: card.branch.baseBranch,
    executionBranch: card.branch.executionBranch,
    worktreeRequired: true,
    pushAllowed: false,
    cardSha256: card.cardSha256,
  });
};

export type { PlanCard };
