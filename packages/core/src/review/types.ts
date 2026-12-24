import { z } from 'zod';

import {
  gitObjectIdSchema,
  hasControlCharacters,
  repoRelativePathSchema,
  reviewerSchema,
  sha256Schema,
  utcTimestampSchema,
} from '../domain/index.js';
import { gitDiffSchema } from '../ports/git.js';
import { reviewLaneSchema } from '../ports/review.js';

export const REVIEW_SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export const reviewSeveritySchema = z.enum(REVIEW_SEVERITIES);
export type ReviewSeverity = z.infer<typeof reviewSeveritySchema>;

export const REVIEW_CATEGORIES = [
  'correctness',
  'security',
  'performance',
  'maintainability',
  'architecture',
  'tests',
  'other',
] as const;
export const reviewCategorySchema = z.enum(REVIEW_CATEGORIES);
export type ReviewCategory = z.infer<typeof reviewCategorySchema>;

export const REVIEW_RECOMMENDATIONS = ['approve', 'request-changes', 'comment'] as const;
export const reviewRecommendationSchema = z.enum(REVIEW_RECOMMENDATIONS);
export type ReviewRecommendation = z.infer<typeof reviewRecommendationSchema>;

export const ARCHITECTURE_STATUSES = ['clear', 'watch', 'block'] as const;
export const architectureStatusSchema = z.enum(ARCHITECTURE_STATUSES);
export type ArchitectureStatus = z.infer<typeof architectureStatusSchema>;

export const REVIEW_STATUSES = ['approved', 'changes-requested', 'commented'] as const;
export const reviewStatusSchema = z.enum(REVIEW_STATUSES);
export type ReviewStatus = z.infer<typeof reviewStatusSchema>;

export const REVIEW_PUBLICATION_STATES = ['draft-only', 'authorized-not-published'] as const;
export const reviewPublicationStateSchema = z.enum(REVIEW_PUBLICATION_STATES);
export type ReviewPublicationState = z.infer<typeof reviewPublicationStateSchema>;

export const REVIEW_MAX_FINDINGS = 128;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const text = (max: number) => z.string().min(1).max(max).refine(nonBlank);
const singleLineText = (max: number) =>
  text(max).refine((value) => !hasControlCharacters(value), 'control characters are not allowed');

export const reviewFindingIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^rev-[a-z0-9][a-z0-9-]*$/, 'expected a review finding id');

const findingFields = {
  id: reviewFindingIdSchema,
  severity: reviewSeveritySchema,
  category: reviewCategorySchema,
  path: repoRelativePathSchema,
  line: z.int().positive(),
  issue: singleLineText(2000),
  risk: singleLineText(1000),
  fix: singleLineText(1000),
};

export const reviewFindingInputSchema = z.strictObject(findingFields);
export type ReviewFindingInput = z.infer<typeof reviewFindingInputSchema>;

export const reviewFindingSchema = z.strictObject({
  ...findingFields,
  lane: reviewLaneSchema,
});
export type ReviewFinding = z.infer<typeof reviewFindingSchema>;

const laneBase = {
  reviewer: reviewerSchema,
  diffSha256: sha256Schema,
  findings: z.array(reviewFindingInputSchema).max(REVIEW_MAX_FINDINGS),
};

export const codeReviewLaneSchema = z
  .strictObject({
    lane: z.literal('code'),
    recommendation: reviewRecommendationSchema,
    ...laneBase,
  })
  .refine(
    (lane) =>
      lane.recommendation === 'request-changes' ||
      !lane.findings.some(
        (finding) => finding.severity === 'critical' || finding.severity === 'high',
      ),
    {
      error: 'a lane with critical or high findings must request changes',
      path: ['recommendation'],
    },
  )
  .refine((lane) => lane.recommendation !== 'request-changes' || lane.findings.length > 0, {
    error: 'a changes-requested lane must record at least one finding',
    path: ['findings'],
  })
  .refine(
    (lane) => new Set(lane.findings.map((finding) => finding.id)).size === lane.findings.length,
    { error: 'lane finding ids must be unique', path: ['findings'] },
  );
export type CodeReviewLane = z.infer<typeof codeReviewLaneSchema>;

export const architectureReviewLaneSchema = z
  .strictObject({
    lane: z.literal('architecture'),
    status: architectureStatusSchema,
    ...laneBase,
  })
  .refine(
    (lane) =>
      lane.status === 'block' ||
      !lane.findings.some(
        (finding) => finding.severity === 'critical' || finding.severity === 'high',
      ),
    {
      error: 'critical or high architecture findings must block the review',
      path: ['status'],
    },
  )
  .refine((lane) => lane.status !== 'block' || lane.findings.length > 0, {
    error: 'a blocked architecture lane must record at least one finding',
    path: ['findings'],
  })
  .refine(
    (lane) => new Set(lane.findings.map((finding) => finding.id)).size === lane.findings.length,
    { error: 'lane finding ids must be unique', path: ['findings'] },
  );
export type ArchitectureReviewLane = z.infer<typeof architectureReviewLaneSchema>;

export const pullRequestRequestSchema = z
  .strictObject({
    title: singleLineText(200),
    body: text(20_000).optional(),
    /** Publishing is never performed by the core; this only records an explicit caller grant. */
    publish: z.boolean().optional(),
    authorizedBy: text(256).optional(),
  })
  .refine((request) => request.publish !== true || request.authorizedBy !== undefined, {
    error: 'publishing a pull request requires explicit permission',
    path: ['authorizedBy'],
  })
  .refine((request) => request.authorizedBy === undefined || request.publish === true, {
    error: 'pull request authorization requires a publish request',
    path: ['authorizedBy'],
  });
export type PullRequestRequest = z.infer<typeof pullRequestRequestSchema>;

export const reviewRequestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  source: z.strictObject({
    base: gitObjectIdSchema,
    result: gitObjectIdSchema,
  }),
  author: reviewerSchema,
  pullRequest: pullRequestRequestSchema.optional(),
});
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export const pullRequestDraftSchema = z
  .strictObject({
    title: singleLineText(200),
    body: text(20_000),
    base: gitObjectIdSchema,
    head: gitObjectIdSchema,
    diffSha256: sha256Schema,
    draft: z.literal(true),
    publication: reviewPublicationStateSchema,
    authorizedBy: text(256).optional(),
  })
  .refine(
    (draft) =>
      draft.publication === 'draft-only'
        ? draft.authorizedBy === undefined
        : draft.authorizedBy !== undefined,
    { error: 'pull request draft publication state and authorization disagree' },
  );
export type PullRequestDraft = z.infer<typeof pullRequestDraftSchema>;

export const reviewCountsSchema = z.strictObject({
  critical: z.int().nonnegative(),
  high: z.int().nonnegative(),
  medium: z.int().nonnegative(),
  low: z.int().nonnegative(),
});
export type ReviewCounts = z.infer<typeof reviewCountsSchema>;

export const reviewResultSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    source: gitDiffSchema,
    author: reviewerSchema,
    status: reviewStatusSchema,
    recommendation: reviewRecommendationSchema,
    code: codeReviewLaneSchema,
    architecture: architectureReviewLaneSchema,
    findings: z.array(reviewFindingSchema).max(REVIEW_MAX_FINDINGS),
    counts: reviewCountsSchema,
    startedAt: utcTimestampSchema,
    endedAt: utcTimestampSchema,
    pullRequestDraft: pullRequestDraftSchema.optional(),
  })
  .superRefine((result, context) => {
    const addIssue = (path: readonly (string | number)[], message: string): void => {
      context.addIssue({ code: 'custom', path: [...path], message });
    };
    if (Date.parse(result.endedAt) < Date.parse(result.startedAt)) {
      addIssue(['endedAt'], 'endedAt must not precede startedAt');
    }
    const sourcePaths = new Set(result.source.files);
    const findingIds = result.findings.map((finding) => finding.id);
    if (new Set(findingIds).size !== findingIds.length) {
      addIssue(['findings'], 'review finding ids must be unique');
    }
    for (const [index, finding] of result.findings.entries()) {
      if (!sourcePaths.has(finding.path)) {
        addIssue(['findings', index, 'path'], 'a finding must cite a changed file');
      }
    }
    const expected = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
    } satisfies ReviewCounts;
    for (const finding of result.findings) expected[finding.severity] += 1;
    if (
      expected.critical !== result.counts.critical ||
      expected.high !== result.counts.high ||
      expected.medium !== result.counts.medium ||
      expected.low !== result.counts.low
    ) {
      addIssue(['counts'], 'review counts do not match findings');
    }
    const codeFindings = result.code.findings;
    const architectureFindings = result.architecture.findings;
    const flattened = [
      ...codeFindings.map((finding) => ({ ...finding, lane: 'code' as const })),
      ...architectureFindings.map((finding) => ({ ...finding, lane: 'architecture' as const })),
    ];
    const laneFindings = new Map(
      flattened.map((finding) => [`${finding.lane}:${finding.id}`, finding]),
    );
    if (
      flattened.length !== result.findings.length ||
      result.findings.some((finding) => {
        const laneFinding = laneFindings.get(`${finding.lane}:${finding.id}`);
        return (
          laneFinding === undefined ||
          laneFinding.severity !== finding.severity ||
          laneFinding.category !== finding.category ||
          laneFinding.path !== finding.path ||
          laneFinding.line !== finding.line ||
          laneFinding.issue !== finding.issue ||
          laneFinding.risk !== finding.risk ||
          laneFinding.fix !== finding.fix
        );
      })
    ) {
      addIssue(['findings'], 'flattened findings do not match the review lanes');
    }
    if (
      result.code.diffSha256 !== result.source.sha256 ||
      result.architecture.diffSha256 !== result.source.sha256
    ) {
      addIssue(['source'], 'every review lane must bind the source diff');
    }
    const sameSession = (left: typeof result.author, right: typeof result.author): boolean =>
      left.sessionId !== undefined &&
      right.sessionId !== undefined &&
      left.sessionId === right.sessionId;
    if (
      result.code.reviewer.identity === result.author.identity ||
      result.architecture.reviewer.identity === result.author.identity ||
      result.code.reviewer.identity === result.architecture.reviewer.identity ||
      sameSession(result.code.reviewer, result.author) ||
      sameSession(result.architecture.reviewer, result.author) ||
      sameSession(result.code.reviewer, result.architecture.reviewer)
    ) {
      addIssue(['architecture', 'reviewer'], 'review lanes must be independent');
    }
    const expectedStatus: ReviewStatus =
      result.code.recommendation === 'request-changes' || result.architecture.status === 'block'
        ? 'changes-requested'
        : result.architecture.status === 'watch' || result.code.recommendation === 'comment'
          ? 'commented'
          : 'approved';
    if (result.status !== expectedStatus) {
      addIssue(['status'], 'review status does not follow from the two lanes');
    }
    const expectedRecommendation: ReviewRecommendation =
      expectedStatus === 'changes-requested'
        ? 'request-changes'
        : expectedStatus === 'commented'
          ? 'comment'
          : 'approve';
    if (result.recommendation !== expectedRecommendation) {
      addIssue(['recommendation'], 'review recommendation does not follow from the two lanes');
    }
    if (
      (result.status === 'approved' || result.status === 'commented') &&
      (result.counts.critical > 0 || result.counts.high > 0)
    ) {
      addIssue(['status'], 'a non-blocking review cannot carry critical or high findings');
    }
  });
export type ReviewResult = z.infer<typeof reviewResultSchema>;
