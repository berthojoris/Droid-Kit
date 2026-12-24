import { z } from 'zod';

import {
  SCHEMA_VERSION,
  evidenceIdSchema,
  repoRelativePathSchema,
  runIdSchema,
  utcTimestampSchema,
} from '../domain/index.js';
import {
  sameSlopSnapshot,
  slopPlanItemSchema,
  slopPlanSchema,
  slopSnapshotSchema,
  slopValidatorSpecsSchema,
} from '../ports/slop.js';
import { runContextSchema } from '../ports/validator.js';

export const SLOP_DEFAULT_MAX_PASSES = 4;
export const SLOP_MAX_PASSES = 4;

export const SLOP_STATUSES = ['cleaned', 'no-change', 'rolled-back', 'blocked'] as const;
export const slopStatusSchema = z.enum(SLOP_STATUSES);
export type SlopStatus = z.infer<typeof slopStatusSchema>;

export const SLOP_REASONS = [
  'all-passes-verified',
  'plan-empty',
  'baseline-failed',
  'plan-invalid',
  'regression',
  'out-of-scope',
  'apply-failed',
  'workspace-unavailable',
  'validator-error',
  'rollback-failed',
  'stalled',
  'aborted',
] as const;
export const slopReasonSchema = z.enum(SLOP_REASONS);
export type SlopReason = z.infer<typeof slopReasonSchema>;

export const SLOP_PASS_STATUSES = [
  'verified',
  'regressed',
  'out-of-scope',
  'apply-failed',
] as const;
export const slopPassStatusSchema = z.enum(SLOP_PASS_STATUSES);
export type SlopPassStatus = z.infer<typeof slopPassStatusSchema>;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const text = (max: number) => z.string().min(1).max(max).refine(nonBlank);

export const slopRequestSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    context: runContextSchema,
    scope: z.array(repoRelativePathSchema).min(1).max(10_000),
    validators: slopValidatorSpecsSchema,
    maxPasses: z.int().min(1).max(SLOP_MAX_PASSES).optional(),
  })
  .refine((request) => new Set(request.scope).size === request.scope.length, {
    error: 'cleanup scope must not contain duplicates',
    path: ['scope'],
  });
export type SlopRequest = z.infer<typeof slopRequestSchema>;

export const slopPassSchema = z.strictObject({
  pass: z.int().min(1).max(SLOP_MAX_PASSES),
  item: slopPlanItemSchema,
  status: slopPassStatusSchema,
  changedFiles: z.array(repoRelativePathSchema).max(10_000),
  evidenceIds: z.array(evidenceIdSchema).max(64),
});
export type SlopPass = z.infer<typeof slopPassSchema>;

export const slopRollbackSchema = z
  .strictObject({
    attempted: z.boolean(),
    restored: z.boolean(),
  })
  .refine((rollback) => rollback.attempted || !rollback.restored, {
    error: 'a rollback cannot be restored without being attempted',
  });
export type SlopRollback = z.infer<typeof slopRollbackSchema>;

export const slopResultSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    runId: runIdSchema,
    status: slopStatusSchema,
    reason: slopReasonSchema,
    baseline: slopSnapshotSchema,
    plan: slopPlanSchema,
    passes: z.array(slopPassSchema).max(SLOP_MAX_PASSES),
    /** Unknown only when a rollback could not be observed; a clean result always has one. */
    final: slopSnapshotSchema.optional(),
    baselineEvidenceIds: z.array(evidenceIdSchema).max(64),
    verificationEvidenceIds: z.array(evidenceIdSchema).max(64),
    rollbackEvidenceIds: z.array(evidenceIdSchema).max(64),
    evidenceIds: z.array(evidenceIdSchema).max(256),
    rollback: slopRollbackSchema,
    startedAt: utcTimestampSchema,
    endedAt: utcTimestampSchema,
    notes: text(2000).optional(),
  })
  .superRefine((result, context) => {
    const addIssue = (path: readonly (string | number)[], message: string): void => {
      context.addIssue({ code: 'custom', path: [...path], message });
    };
    const allEvidence = [
      ...result.baselineEvidenceIds,
      ...result.verificationEvidenceIds,
      ...result.rollbackEvidenceIds,
      ...result.passes.flatMap((pass) => pass.evidenceIds),
    ];
    if (new Set(allEvidence).size !== allEvidence.length) {
      addIssue(['evidenceIds'], 'cleanup evidence ids must be unique');
    }
    if (new Set(result.evidenceIds).size !== result.evidenceIds.length) {
      addIssue(['evidenceIds'], 'result evidence ids must be unique');
    }
    if (
      result.evidenceIds.length !== allEvidence.length ||
      allEvidence.some((id) => !result.evidenceIds.includes(id))
    ) {
      addIssue(['evidenceIds'], 'result evidence ids must include every cleanup evidence id');
    }
    const passNumbers = result.passes.map((pass) => pass.pass);
    if (passNumbers.some((pass, index) => pass !== index + 1)) {
      addIssue(['passes'], 'cleanup passes must be sequential');
    }
    if (result.status === 'cleaned') {
      if (result.passes.length === 0 || result.passes.some((pass) => pass.status !== 'verified')) {
        addIssue(['status'], 'a cleaned result must have only verified passes');
      }
      if (result.rollback.attempted || result.rollback.restored) {
        addIssue(['rollback'], 'a cleaned result must not have rolled back');
      }
      if (result.verificationEvidenceIds.length === 0) {
        addIssue(['verificationEvidenceIds'], 'a cleaned result needs verification evidence');
      }
      if (result.final === undefined) {
        addIssue(['final'], 'a cleaned result must record a final snapshot');
      } else if (sameSlopSnapshot(result.final, result.baseline)) {
        addIssue(['final'], 'a cleaned result must change the snapshot');
      } else if (
        result.final.base !== result.baseline.base ||
        result.final.diffSha256 === result.baseline.diffSha256
      ) {
        addIssue(['final'], 'a cleaned result must change the diff on the baseline commit');
      }
    }
    if (result.status === 'no-change') {
      if (result.passes.length !== 0 || result.rollback.attempted) {
        addIssue(['status'], 'a no-change result cannot have applied passes or a rollback');
      }
      if (result.final === undefined || !sameSlopSnapshot(result.final, result.baseline)) {
        addIssue(['final'], 'a no-change result must preserve the baseline snapshot');
      }
    }
    if (result.status === 'rolled-back') {
      if (!result.rollback.attempted || !result.rollback.restored) {
        addIssue(['rollback'], 'a rolled-back result must prove restoration');
      }
      if (result.final === undefined || !sameSlopSnapshot(result.final, result.baseline)) {
        addIssue(['final'], 'a rolled-back result must restore the baseline snapshot');
      }
      if (result.passes.every((pass) => pass.status === 'verified')) {
        addIssue(['passes'], 'a rolled-back result needs a failed pass');
      }
    }
    if (Date.parse(result.endedAt) < Date.parse(result.startedAt)) {
      addIssue(['endedAt'], 'endedAt must not precede startedAt');
    }
  });
export type SlopResult = z.infer<typeof slopResultSchema>;
