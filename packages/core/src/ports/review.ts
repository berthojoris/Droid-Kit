import { z } from 'zod';

import { gitObjectIdSchema, type Reviewer } from '../domain/index.js';

import type { GitDiff } from './git.js';

export const REVIEW_LANES = ['code', 'architecture'] as const;
export const reviewLaneSchema = z.enum(REVIEW_LANES);
export type ReviewLane = z.infer<typeof reviewLaneSchema>;

export const reviewSourceRequestSchema = z.strictObject({
  base: gitObjectIdSchema,
  result: gitObjectIdSchema,
});
export type ReviewSourceRequest = z.infer<typeof reviewSourceRequestSchema>;

/** A read-only snapshot of the exact commit range a review must bind. */
export interface ReviewSourcePort {
  snapshot(request: ReviewSourceRequest, signal: AbortSignal): Promise<GitDiff>;
}

export interface ReviewLaneInput {
  readonly lane: ReviewLane;
  readonly source: GitDiff;
  readonly author: Reviewer;
  readonly signal: AbortSignal;
}

/**
 * A reviewer lane reads the source through its own read-only tools. The result is untrusted and
 * validated by the core; the core cannot prove the adapter actually inspected every file.
 */
export interface ReviewLanePort {
  review(input: ReviewLaneInput): Promise<unknown>;
}
