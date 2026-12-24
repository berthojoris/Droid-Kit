import { z } from 'zod';

import {
  absolutePathSchema,
  nonNegativeIntSchema,
  opaqueIdSchema,
  planIdSchema,
  positiveIntSchema,
  reviewerSchema,
  runIdSchema,
  sha256Schema,
  utcTimestampSchema,
} from '../domain/index.js';
import {
  planArtifactSchema,
  planParentSessionIdSchema,
  type PlanArtifact,
} from '../planning/index.js';

export const RALPLAN_MODES = ['interactive', 'advisory', 'deliberate'] as const;
export const ralplanModeSchema = z.enum(RALPLAN_MODES);
export type RalplanMode = z.infer<typeof ralplanModeSchema>;

export const RALPLAN_REVIEW_ROLES = ['user-draft', 'architect', 'critic', 'user-final'] as const;
export const ralplanReviewRoleSchema = z.enum(RALPLAN_REVIEW_ROLES);
export type RalplanReviewRole = z.infer<typeof ralplanReviewRoleSchema>;

export const RALPLAN_VERDICTS = ['approve', 'reject', 'blocked'] as const;
export const ralplanVerdictSchema = z.enum(RALPLAN_VERDICTS);
export type RalplanVerdict = z.infer<typeof ralplanVerdictSchema>;

export const RALPLAN_STATUSES = [
  'draft-review',
  'architect-review',
  'critic-review',
  'awaiting-final',
  'revision-required',
  'approved',
  'planned',
  'blocked',
] as const;
export const ralplanStatusSchema = z.enum(RALPLAN_STATUSES);
export type RalplanStatus = z.infer<typeof ralplanStatusSchema>;

export const RALPLAN_BLOCK_REASONS = ['architect', 'critic', 'user', 'iteration-cap'] as const;
export const ralplanBlockReasonSchema = z.enum(RALPLAN_BLOCK_REASONS);
export type RalplanBlockReason = z.infer<typeof ralplanBlockReasonSchema>;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const textSchema = z.string().min(1).max(2_000).refine(nonBlank);

export const ralplanFindingSchema = z.strictObject({
  severity: z.enum(['block', 'major', 'minor', 'info']),
  message: textSchema,
});
export type RalplanFinding = z.infer<typeof ralplanFindingSchema>;

export const ralplanPreMortemSchema = z.strictObject({
  scenario: textSchema,
  mitigation: textSchema,
});

export const ralplanTestMatrixEntrySchema = z.strictObject({
  level: z.enum(['unit', 'integration', 'e2e', 'observability']),
  check: textSchema,
});

/** The expanded review required by deliberate mode. */
export const deliberateReviewSchema = z.strictObject({
  preMortem: z.array(ralplanPreMortemSchema).length(3),
  architecture: textSchema,
  observability: textSchema,
  testMatrix: z.array(ralplanTestMatrixEntrySchema).min(1).max(64),
});
export type DeliberateReview = z.infer<typeof deliberateReviewSchema>;

const reviewBaseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  receiptId: opaqueIdSchema,
  planId: planIdSchema,
  planRevision: nonNegativeIntSchema,
  planSha256: sha256Schema,
  iteration: positiveIntSchema,
  role: ralplanReviewRoleSchema,
  verdict: ralplanVerdictSchema,
  reviewer: reviewerSchema,
  author: reviewerSchema,
  findings: z.array(ralplanFindingSchema).max(64),
  deliberateReview: deliberateReviewSchema.optional(),
  reviewedAt: utcTimestampSchema,
});
type ReviewBase = z.infer<typeof reviewBaseSchema>;

export const ralplanReviewReceiptSchema = reviewBaseSchema
  .extend({ receiptSha256: sha256Schema })
  .refine(
    (receipt) =>
      receipt.reviewer.identity !== receipt.author.identity &&
      (receipt.reviewer.sessionId === undefined ||
        receipt.author.sessionId === undefined ||
        receipt.reviewer.sessionId !== receipt.author.sessionId),
    { error: 'a reviewer cannot review their own draft', path: ['reviewer'] },
  )
  .refine((receipt) => receipt.verdict === 'approve' || receipt.findings.length > 0, {
    error: 'a non-approving review must record at least one finding',
    path: ['findings'],
  });
export type RalplanReviewReceipt = z.infer<typeof ralplanReviewReceiptSchema>;

export const ralplanReviewInputSchema = z.strictObject({
  iteration: positiveIntSchema,
  planRevision: nonNegativeIntSchema,
  planSha256: sha256Schema,
  role: ralplanReviewRoleSchema,
  verdict: ralplanVerdictSchema,
  reviewer: reviewerSchema,
  findings: z.array(ralplanFindingSchema).max(64),
  deliberateReview: deliberateReviewSchema.optional(),
});
export type RalplanReviewInput = z.infer<typeof ralplanReviewInputSchema>;

export const ralplanHandoffSchema = z.strictObject({
  schemaVersion: z.literal(1),
  authorized: z.literal(true),
  source: z.literal('ralplan'),
  planId: planIdSchema,
  planRevision: nonNegativeIntSchema,
  planSha256: sha256Schema,
  architectReceiptId: opaqueIdSchema,
  criticReceiptId: opaqueIdSchema,
  userReceiptId: opaqueIdSchema.optional(),
  authorizedAt: utcTimestampSchema,
});
export type RalplanHandoff = z.infer<typeof ralplanHandoffSchema>;

export const ralplanIterationSchema = z.strictObject({
  index: positiveIntSchema,
  planRevision: nonNegativeIntSchema,
  planSha256: sha256Schema,
  snapshotPath: absolutePathSchema,
  status: ralplanStatusSchema,
  architect: ralplanReviewReceiptSchema.optional(),
  critic: ralplanReviewReceiptSchema.optional(),
  userDraft: ralplanReviewReceiptSchema.optional(),
  userFinal: ralplanReviewReceiptSchema.optional(),
});
export type RalplanIteration = z.infer<typeof ralplanIterationSchema>;

export const RALPLAN_MAX_ITERATIONS = 5;

const reviewersSchema = z.strictObject({
  planner: reviewerSchema,
  architect: reviewerSchema,
  critic: reviewerSchema,
});

export const ralplanStartInputSchema = z.strictObject({
  planId: planIdSchema,
  parentSessionId: planParentSessionIdSchema,
  mode: ralplanModeSchema,
  reviewers: reviewersSchema,
  maxIterations: z.int().min(1).max(RALPLAN_MAX_ITERATIONS).optional(),
});
export type RalplanStartInput = z.infer<typeof ralplanStartInputSchema>;

const sessionBaseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  sessionId: z.uuid(),
  planId: planIdSchema,
  runId: runIdSchema,
  parentSessionId: planParentSessionIdSchema,
  mode: ralplanModeSchema,
  reviewers: reviewersSchema,
  maxIterations: z.int().min(1).max(RALPLAN_MAX_ITERATIONS),
  currentIteration: positiveIntSchema,
  status: ralplanStatusSchema,
  plan: planArtifactSchema,
  iterations: z.array(ralplanIterationSchema).min(1).max(RALPLAN_MAX_ITERATIONS),
  executionAuthorized: z.boolean(),
  handoff: ralplanHandoffSchema.optional(),
  blockedReason: ralplanBlockReasonSchema.optional(),
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
});

export const ralplanSessionSchema = sessionBaseSchema
  .refine(
    (session) =>
      session.iterations.length === session.currentIteration &&
      session.iterations.every((iteration, index) => iteration.index === index + 1),
    {
      error: 'iterations must be contiguous and end at the current iteration',
      path: ['iterations'],
    },
  )
  .refine(
    (session) => {
      const current = session.iterations[session.currentIteration - 1];
      return current !== undefined && current.status === session.status;
    },
    { error: 'session status must match the current iteration', path: ['status'] },
  )
  .refine(
    (session) => {
      const current = session.iterations[session.currentIteration - 1];
      return (
        current !== undefined &&
        current.planRevision === session.plan.plan.revision &&
        current.planSha256 === session.plan.plan.sha256
      );
    },
    { error: 'current plan must match the current iteration', path: ['plan'] },
  )
  .refine((session) => session.executionAuthorized === (session.status === 'approved'), {
    error: 'execution authorization must match an approved plan',
    path: ['executionAuthorized'],
  })
  .refine((session) => (session.status === 'approved' ? session.handoff !== undefined : true), {
    error: 'an approved plan requires an execution handoff',
    path: ['handoff'],
  })
  .refine((session) => (session.handoff === undefined ? true : session.status === 'approved'), {
    error: 'a handoff is only valid for an approved plan',
    path: ['handoff'],
  })
  .refine((session) => (session.status === 'planned' ? session.mode === 'advisory' : true), {
    error: 'planned without execution is only valid in advisory mode',
    path: ['status'],
  })
  .refine((session) => (session.status === 'approved' ? session.mode !== 'advisory' : true), {
    error: 'advisory plans cannot authorize execution',
    path: ['status'],
  })
  .refine(
    (session) =>
      session.status === 'blocked'
        ? session.blockedReason !== undefined
        : session.blockedReason === undefined,
    {
      error: 'blocked status requires a block reason and other statuses must omit it',
      path: ['blockedReason'],
    },
  );
export type RalplanSession = z.infer<typeof ralplanSessionSchema>;

export type RalplanPlanArtifact = PlanArtifact;
export type RalplanReviewReceiptBody = ReviewBase;
