import { z } from 'zod';

import {
  absolutePathSchema,
  planIdSchema,
  planSchema,
  repoRelativePathSchema,
  runIdSchema,
  sha256Schema,
} from '../domain/index.js';

export const PLAN_MODES = ['direct', 'interview', 'review'] as const;
export const planModeSchema = z.enum(PLAN_MODES);
export type PlanMode = z.infer<typeof planModeSchema>;

export const PLAN_COMPLEXITIES = ['low', 'medium', 'high'] as const;
export const planComplexitySchema = z.enum(PLAN_COMPLEXITIES);
export type PlanComplexity = z.infer<typeof planComplexitySchema>;

export const PLAN_EVIDENCE_KINDS = ['test', 'command', 'artifact', 'review', 'manual'] as const;
export const planEvidenceKindSchema = z.enum(PLAN_EVIDENCE_KINDS);
export type PlanEvidenceKind = z.infer<typeof planEvidenceKindSchema>;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const pathKey = (value: string): string => value.replaceAll('\\', '/');
const textKey = (value: string): string => value.trim();
const noControlBreaks = (value: string): boolean =>
  !value.includes('\u0000') && !value.includes('\r') && !value.includes('\n');
const planTextSchema = z.string().min(1).max(2000).refine(nonBlank);
const planLongTextSchema = z.string().min(1).max(8000).refine(nonBlank);
const planTitleSchema = z
  .string()
  .min(1)
  .max(200)
  .refine(nonBlank)
  .refine(noControlBreaks, 'expected a single-line plan title');
export const planParentSessionIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(noControlBreaks, 'expected a single-line session id');

export const affectedPathSchema = z.strictObject({
  path: repoRelativePathSchema,
  change: planTextSchema,
});
export type AffectedPath = z.infer<typeof affectedPathSchema>;

export const planAcceptanceCriterionSchema = z
  .strictObject({
    criterion: planTextSchema,
    verification: planTextSchema,
    kind: planEvidenceKindSchema,
  })
  .refine((entry) => entry.criterion.trim() !== entry.verification.trim(), {
    error: 'verification must be a check, not a copy of the criterion',
    path: ['verification'],
  });
export type PlanAcceptanceCriterion = z.infer<typeof planAcceptanceCriterionSchema>;

export const planRiskSchema = z.strictObject({
  risk: planTextSchema,
  mitigation: planTextSchema,
});
export type PlanRisk = z.infer<typeof planRiskSchema>;

export const sourceInterviewSchema = z.strictObject({
  interviewId: z.uuid(),
  parentSessionId: planParentSessionIdSchema,
  specSha256: sha256Schema,
});
export type SourceInterview = z.infer<typeof sourceInterviewSchema>;

const planDraftBaseSchema = z.strictObject({
  mode: planModeSchema,
  title: planTitleSchema,
  summary: planLongTextSchema,
  affectedPaths: z.array(affectedPathSchema).min(1).max(128),
  dependencyOrder: z.array(planTextSchema).min(1).max(64),
  acceptanceCriteria: z.array(planAcceptanceCriterionSchema).min(1).max(64),
  failureAndRollback: planLongTextSchema,
  risks: z.array(planRiskSchema).min(1).max(64),
  complexity: planComplexitySchema,
  nonGoals: z.array(planTextSchema).max(64),
  assumptions: z.array(planTextSchema).max(64),
  sourceInterview: sourceInterviewSchema.optional(),
});

export const planDraftSchema = planDraftBaseSchema
  .refine(
    (draft) =>
      new Set(draft.affectedPaths.map((entry) => pathKey(entry.path))).size ===
      draft.affectedPaths.length,
    { error: 'affected paths must be unique', path: ['affectedPaths'] },
  )
  .refine(
    (draft) =>
      new Set(draft.acceptanceCriteria.map((entry) => textKey(entry.criterion))).size ===
      draft.acceptanceCriteria.length,
    { error: 'acceptance criteria must be unique', path: ['acceptanceCriteria'] },
  )
  .refine(
    (draft) =>
      new Set(draft.dependencyOrder.map((entry) => textKey(entry))).size ===
      draft.dependencyOrder.length,
    { error: 'dependency order entries must be unique', path: ['dependencyOrder'] },
  )
  .refine(
    (draft) =>
      draft.mode === 'direct'
        ? draft.sourceInterview === undefined
        : draft.mode === 'interview'
          ? draft.sourceInterview !== undefined
          : true,
    {
      error: 'direct plans have no interview source; interview plans require one',
      path: ['sourceInterview'],
    },
  );
export type PlanDraft = z.infer<typeof planDraftSchema>;

export const createPlanInputSchema = z.strictObject({
  runId: runIdSchema,
  projectRoot: absolutePathSchema,
  planId: planIdSchema.optional(),
  draft: planDraftSchema,
});
export type CreatePlanInput = z.infer<typeof createPlanInputSchema>;

const planArtifactBaseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  plan: planSchema,
  mode: planModeSchema,
  reviewRequired: z.boolean(),
  sourceInterview: sourceInterviewSchema.optional(),
  title: planTitleSchema,
  summary: planLongTextSchema,
  affectedPaths: z.array(affectedPathSchema).min(1).max(128),
  dependencyOrder: z.array(planTextSchema).min(1).max(64),
  acceptanceCriteria: z.array(planAcceptanceCriterionSchema).min(1).max(64),
  failureAndRollback: planLongTextSchema,
  risks: z.array(planRiskSchema).min(1).max(64),
  complexity: planComplexitySchema,
  nonGoals: z.array(planTextSchema).max(64),
  assumptions: z.array(planTextSchema).max(64),
});

export const planArtifactSchema = planArtifactBaseSchema
  .refine((artifact) => artifact.reviewRequired === (artifact.mode === 'review'), {
    error: 'reviewRequired must be true only for review mode',
    path: ['reviewRequired'],
  })
  .refine(
    (artifact) =>
      artifact.mode === 'direct'
        ? artifact.sourceInterview === undefined
        : artifact.mode === 'interview'
          ? artifact.sourceInterview !== undefined
          : true,
    { error: 'source interview does not match the plan mode', path: ['sourceInterview'] },
  )
  .refine(
    (artifact) =>
      new Set(artifact.affectedPaths.map((entry) => pathKey(entry.path))).size ===
      artifact.affectedPaths.length,
    { error: 'affected paths must be unique', path: ['affectedPaths'] },
  )
  .refine(
    (artifact) =>
      new Set(artifact.acceptanceCriteria.map((entry) => textKey(entry.criterion))).size ===
      artifact.acceptanceCriteria.length,
    { error: 'acceptance criteria must be unique', path: ['acceptanceCriteria'] },
  )
  .refine(
    (artifact) =>
      new Set(artifact.dependencyOrder.map((entry) => textKey(entry))).size ===
      artifact.dependencyOrder.length,
    { error: 'dependency order entries must be unique', path: ['dependencyOrder'] },
  );
export type PlanArtifact = z.infer<typeof planArtifactSchema>;
