import { z } from 'zod';

import {
  planIdSchema,
  planStatusSchema,
  repoRelativePathSchema,
  runIdSchema,
  sha256Schema,
  utcTimestampSchema,
} from '../domain/index.js';
import {
  planComplexitySchema,
  planEvidenceKindSchema,
  planModeSchema,
  type PlanArtifact,
} from '../planning/index.js';
import { ralplanModeSchema, type RalplanSession } from '../ralplan/index.js';
import {
  researchHandoffTargetSchema,
  researchIdSchema,
  type ResearchArtifact,
} from '../research/index.js';

export const PLAN_CARD_REVIEW_STATES = [
  'not-required',
  'missing',
  'pending',
  'approved',
  'blocked',
  'revision-required',
  'advisory',
] as const;
export const planCardReviewStateSchema = z.enum(PLAN_CARD_REVIEW_STATES);
export type PlanCardReviewState = z.infer<typeof planCardReviewStateSchema>;

export const PLAN_CARD_ROLES = ['user-draft', 'architect', 'critic', 'user-final'] as const;
export const planCardRoleSchema = z.enum(PLAN_CARD_ROLES);
export type PlanCardRole = z.infer<typeof planCardRoleSchema>;

export const PLAN_CARD_VERDICTS = ['approve', 'reject', 'blocked'] as const;
export const planCardVerdictSchema = z.enum(PLAN_CARD_VERDICTS);
export type PlanCardVerdict = z.infer<typeof planCardVerdictSchema>;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const cardText = (max: number) => z.string().min(1).max(max).refine(nonBlank);

export const planCardFindingSchema = z.strictObject({
  severity: z.enum(['block', 'major', 'minor', 'info']),
  message: cardText(2000),
});
export type PlanCardFinding = z.infer<typeof planCardFindingSchema>;

export const planCardReceiptSchema = z.strictObject({
  role: planCardRoleSchema,
  verdict: planCardVerdictSchema,
  reviewerIdentity: z.string().min(1).max(256),
  reviewerSessionId: z.string().min(1).max(256).optional(),
  receiptSha256: sha256Schema,
  reviewedAt: utcTimestampSchema,
  findings: z.array(planCardFindingSchema).max(64),
});
export type PlanCardReceipt = z.infer<typeof planCardReceiptSchema>;

export const planCardPlanSchema = z.strictObject({
  planId: planIdSchema,
  runId: runIdSchema,
  revision: z.int().nonnegative(),
  sha256: sha256Schema,
  title: z.string().min(1).max(200),
  summary: cardText(8000),
  mode: planModeSchema,
  status: planStatusSchema,
  reviewRequired: z.boolean(),
  affectedPaths: z
    .array(z.strictObject({ path: repoRelativePathSchema, change: cardText(2000) }))
    .max(128),
  dependencyOrder: z.array(cardText(2000)).max(64),
  acceptanceCriteria: z
    .array(
      z.strictObject({
        criterion: cardText(2000),
        verification: cardText(2000),
        kind: planEvidenceKindSchema,
      }),
    )
    .max(64),
  risks: z.array(z.strictObject({ risk: cardText(2000), mitigation: cardText(2000) })).max(64),
  failureAndRollback: cardText(8000),
  complexity: planComplexitySchema,
  nonGoals: z.array(cardText(2000)).max(64),
  assumptions: z.array(cardText(2000)).max(64),
});
export type PlanCardPlan = z.infer<typeof planCardPlanSchema>;

export const planCardReviewSchema = z.strictObject({
  required: z.boolean(),
  state: planCardReviewStateSchema,
  sessionId: z.uuid().optional(),
  mode: ralplanModeSchema.optional(),
  iteration: z.int().positive().optional(),
  receipts: z.array(planCardReceiptSchema).max(4),
});
export type PlanCardReview = z.infer<typeof planCardReviewSchema>;

export const planCardResearchSchema = z.strictObject({
  researchId: researchIdSchema,
  handoffTarget: researchHandoffTargetSchema,
  evidenceSha256: sha256Schema,
  staleSourceIds: z.array(z.string().min(1).max(64)).max(8),
  undatedSourceIds: z.array(z.string().min(1).max(64)).max(8),
});
export type PlanCardResearch = z.infer<typeof planCardResearchSchema>;

const branchNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, 'expected a safe branch name')
  .refine(
    (value) =>
      !value.includes('..') &&
      !value.includes('//') &&
      !value.includes('@{') &&
      !value.includes('\\') &&
      !value.endsWith('/') &&
      !value.endsWith('.') &&
      !value.endsWith('.lock'),
    'unsafe branch name',
  );
export type PlanBranchName = z.infer<typeof branchNameSchema>;

export const planningBranchPolicySchema = z.strictObject({
  baseBranch: branchNameSchema,
  executionBranch: branchNameSchema.optional(),
  protectedBranches: z.array(branchNameSchema).min(1).max(32).default(['main', 'master', 'trunk']),
});
export type PlanningBranchPolicy = z.infer<typeof planningBranchPolicySchema>;

export const planCardBranchSchema = z.strictObject({
  baseBranch: branchNameSchema,
  executionBranch: branchNameSchema,
  worktreeRequired: z.literal(true),
  pushAllowed: z.literal(false),
});
export type PlanCardBranch = z.infer<typeof planCardBranchSchema>;

export const planCardGateSchema = z.strictObject({
  approved: z.boolean(),
  executionAuthorized: z.boolean(),
  blockers: z.array(cardText(500)).max(16),
  warnings: z.array(cardText(500)).max(16),
});
export type PlanCardGate = z.infer<typeof planCardGateSchema>;

const planCardBaseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  plan: planCardPlanSchema,
  review: planCardReviewSchema,
  research: planCardResearchSchema.optional(),
  branch: planCardBranchSchema,
  gate: planCardGateSchema,
  cardSha256: sha256Schema,
});

export const planCardSchema = planCardBaseSchema
  .refine((card) => card.gate.executionAuthorized === card.gate.approved, {
    error: 'execution authorization must match the approval gate',
    path: ['gate'],
  })
  .refine((card) => card.gate.approved === (card.gate.blockers.length === 0), {
    error: 'blockers must match the approval gate',
    path: ['gate'],
  })
  .refine(
    (card) =>
      card.gate.approved ===
      (card.review.state === 'approved' || card.review.state === 'not-required'),
    { error: 'approval gate must match the review state', path: ['gate'] },
  )
  .refine(
    (card) =>
      new Set(card.review.receipts.map((receipt) => receipt.role)).size ===
      card.review.receipts.length,
    { error: 'review receipt roles must be unique', path: ['review', 'receipts'] },
  )
  .superRefine((card, context) => {
    const { review } = card;
    const receiptFor = (role: PlanCardRole): PlanCardReceipt | undefined =>
      review.receipts.find((receipt) => receipt.role === role);
    const hasArchitect = receiptFor('architect')?.verdict === 'approve';
    const hasCritic = receiptFor('critic')?.verdict === 'approve';
    const hasUserFinal = receiptFor('user-final')?.verdict === 'approve';
    const hasSessionRef =
      review.sessionId !== undefined && review.mode !== undefined && review.iteration !== undefined;
    if (review.state === 'not-required') {
      if (review.required || review.receipts.length > 0 || hasSessionRef) {
        context.addIssue({
          code: 'custom',
          path: ['review'],
          message: 'not-required review has review evidence',
        });
      }
      return;
    }
    if (review.state === 'missing') {
      if (!review.required || review.receipts.length > 0 || hasSessionRef) {
        context.addIssue({
          code: 'custom',
          path: ['review'],
          message: 'missing review has unexpected evidence',
        });
      }
      return;
    }
    if (!review.required || !hasSessionRef) {
      context.addIssue({
        code: 'custom',
        path: ['review'],
        message: 'review state must identify its session and requirement',
      });
    }
    if (review.mode === 'advisory' && review.state !== 'advisory') {
      context.addIssue({
        code: 'custom',
        path: ['review', 'state'],
        message: 'advisory review must advertise the advisory state',
      });
    }
    if (review.state === 'advisory' && review.mode !== 'advisory') {
      context.addIssue({
        code: 'custom',
        path: ['review', 'mode'],
        message: 'non-advisory review cannot advertise the advisory state',
      });
    }
    if (review.state === 'approved') {
      if (review.mode === 'advisory') {
        context.addIssue({
          code: 'custom',
          path: ['review', 'state'],
          message: 'advisory review cannot be approved for execution',
        });
      }
      if (!hasArchitect || !hasCritic) {
        context.addIssue({
          code: 'custom',
          path: ['review', 'receipts'],
          message: 'approved review requires architect and critic approvals',
        });
      }
      if (review.mode === 'interactive' && !hasUserFinal) {
        context.addIssue({
          code: 'custom',
          path: ['review', 'receipts'],
          message: 'interactive approval requires final user approval',
        });
      }
    }
  });
export type PlanCard = z.infer<typeof planCardSchema>;

export const planExecutionAuthorizationSchema = z.strictObject({
  planId: planIdSchema,
  planRevision: z.int().nonnegative(),
  planSha256: sha256Schema,
  baseBranch: branchNameSchema,
  executionBranch: branchNameSchema,
  worktreeRequired: z.literal(true),
  pushAllowed: z.literal(false),
  cardSha256: sha256Schema,
});
export type PlanExecutionAuthorization = z.infer<typeof planExecutionAuthorizationSchema>;

export interface BuildPlanCardInput {
  readonly plan: PlanArtifact;
  readonly planMarkdown: string;
  readonly ralplan?: RalplanSession;
  readonly research?: ResearchArtifact;
  readonly branchPolicy: PlanningBranchPolicy;
}
