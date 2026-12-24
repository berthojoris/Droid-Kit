import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  evidenceIdSchema,
  gitObjectIdSchema,
  nonNegativeIntSchema,
  opaqueIdSchema,
  redactedArgvSchema,
  runIdSchema,
  sha256Schema,
  taskIdSchema,
  utcTimestampSchema,
  workingDirectorySchema,
} from './primitives.js';

export const EVIDENCE_STATUSES = ['pass', 'fail', 'unknown', 'blocked'] as const;
export const evidenceStatusSchema = z.enum(EVIDENCE_STATUSES);
export type EvidenceStatus = z.infer<typeof evidenceStatusSchema>;

export const artifactSchema = z.strictObject({
  path: absolutePathSchema,
  sha256: sha256Schema,
  sizeBytes: nonNegativeIntSchema.optional(),
});
export type Artifact = z.infer<typeof artifactSchema>;

export const testResultsSchema = z.strictObject({
  passed: nonNegativeIntSchema,
  failed: nonNegativeIntSchema,
  skipped: nonNegativeIntSchema,
  durationMs: nonNegativeIntSchema.optional(),
});
export type TestResults = z.infer<typeof testResultsSchema>;

export const reviewerSchema = z.strictObject({
  identity: z.string().min(1).max(256),
  /** Reviewers invoked without a resumable engine session omit the session handle. */
  sessionId: opaqueIdSchema.optional(),
});
export type Reviewer = z.infer<typeof reviewerSchema>;

const evidenceBaseSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  evidenceId: evidenceIdSchema,
  runId: runIdSchema,
  taskId: taskIdSchema.optional(),
  planRevision: nonNegativeIntSchema,
  repoBase: gitObjectIdSchema,
  resultCommit: gitObjectIdSchema.optional(),
  diffSha: sha256Schema.optional(),
  argv: redactedArgvSchema,
  cwd: workingDirectorySchema,
  startedAt: utcTimestampSchema,
  endedAt: utcTimestampSchema,
  exitCode: z.int().optional(),
  status: evidenceStatusSchema,
  // Analysis-only tasks legitimately produce no artifacts, so an empty list is not a failure.
  artifacts: z.array(artifactSchema).max(256),
  testResults: testResultsSchema.optional(),
  reviewer: reviewerSchema.optional(),
  notes: z.string().max(4096).optional(),
});

export const evidenceSchema = evidenceBaseSchema.refine(
  (evidence) => Date.parse(evidence.endedAt) >= Date.parse(evidence.startedAt),
  { error: 'endedAt must not precede startedAt', path: ['endedAt'] },
);
export type Evidence = z.infer<typeof evidenceSchema>;
