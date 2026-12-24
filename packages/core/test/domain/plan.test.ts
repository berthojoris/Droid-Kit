import { describe, expect, it } from 'vitest';

import {
  PLAN_STATUSES,
  ReceiptMismatchError,
  assertPlanReceiptMatches,
  planSchema,
} from '../../src/domain/index.js';
import { loadValidFixture } from './fixtures.js';

const plan = planSchema.parse(loadValidFixture('plan.v1.json'));

describe('planSchema', () => {
  it('accepts the v1 fixture', () => {
    expect(plan.revision).toBe(2);
    expect(plan.reviewReceipt?.revision).toBe(2);
  });

  it('accepts every documented plan status', () => {
    for (const status of PLAN_STATUSES) {
      expect(planSchema.safeParse({ ...plan, status }).success).toBe(true);
    }
  });

  it('rejects an undocumented status', () => {
    expect(planSchema.safeParse({ ...plan, status: 'archived' }).success).toBe(false);
  });

  it('rejects a relative plan path', () => {
    expect(planSchema.safeParse({ ...plan, path: 'plan.md' }).success).toBe(false);
  });

  it('rejects a receipt with an unknown key', () => {
    expect(
      planSchema.safeParse({
        ...plan,
        reviewReceipt: { planSha256: plan.sha256, revision: 2, approved: true },
      }).success,
    ).toBe(false);
  });

  it('rejects unknown keys', () => {
    expect(planSchema.safeParse({ ...plan, approved: true }).success).toBe(false);
  });

  it('rejects a negative revision', () => {
    expect(planSchema.safeParse({ ...plan, revision: -1 }).success).toBe(false);
  });
});

describe('assertPlanReceiptMatches', () => {
  it('accepts a receipt bound to the exact plan bytes and revision', () => {
    expect(() => {
      assertPlanReceiptMatches(plan, { planSha256: plan.sha256, revision: plan.revision });
    }).not.toThrow();
  });

  it('rejects a receipt for a different revision', () => {
    expect(() => {
      assertPlanReceiptMatches(plan, { planSha256: plan.sha256, revision: plan.revision + 1 });
    }).toThrow(ReceiptMismatchError);
  });

  it('rejects a receipt for different plan bytes', () => {
    let error: unknown;
    try {
      assertPlanReceiptMatches(plan, { planSha256: 'b'.repeat(64), revision: plan.revision });
    } catch (caught: unknown) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ReceiptMismatchError);
    if (error instanceof ReceiptMismatchError) {
      expect(error.code).toBe('receipt-mismatch');
    }
  });
});
