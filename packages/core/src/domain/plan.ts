import { z } from 'zod';

import { ReceiptMismatchError } from './errors.js';
import {
  SCHEMA_VERSION,
  absolutePathSchema,
  nonNegativeIntSchema,
  opaqueIdSchema,
  planIdSchema,
  runIdSchema,
  sha256Schema,
  utcTimestampSchema,
} from './primitives.js';

export const PLAN_STATUSES = ['draft', 'approved', 'rejected', 'superseded'] as const;
export const planStatusSchema = z.enum(PLAN_STATUSES);
export type PlanStatus = z.infer<typeof planStatusSchema>;

export const planReviewReceiptSchema = z.strictObject({
  planSha256: sha256Schema,
  revision: nonNegativeIntSchema,
});
export type PlanReviewReceipt = z.infer<typeof planReviewReceiptSchema>;

export const planSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  planId: planIdSchema,
  runId: runIdSchema,
  revision: nonNegativeIntSchema,
  status: planStatusSchema,
  path: absolutePathSchema,
  sha256: sha256Schema,
  createdAt: utcTimestampSchema,
  approvedAt: utcTimestampSchema.optional(),
  approvedBy: opaqueIdSchema.optional(),
  reviewReceipt: planReviewReceiptSchema.optional(),
});
export type Plan = z.infer<typeof planSchema>;

/**
 * Receipts are validated separately from the plan document because a receipt can arrive after
 * the plan was written, and a mismatched receipt must invalidate review rather than the plan.
 */
export const assertPlanReceiptMatches = (plan: Plan, receipt: PlanReviewReceipt): void => {
  if (receipt.revision !== plan.revision) {
    throw new ReceiptMismatchError(
      `review receipt covers plan revision ${String(receipt.revision)}, but the plan is at revision ${String(plan.revision)}`,
    );
  }
  if (receipt.planSha256 !== plan.sha256) {
    throw new ReceiptMismatchError('review receipt digest does not match the plan bytes');
  }
};
