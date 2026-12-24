import { z } from 'zod';

import { repoRelativePathSchema, sha256Schema, utcTimestampSchema } from '../domain/index.js';

export const ANALYSIS_LABELS = ['evidence', 'inference', 'unknown'] as const;
export const analysisLabelSchema = z.enum(ANALYSIS_LABELS);
export type AnalysisLabel = z.infer<typeof analysisLabelSchema>;

export const ANALYSIS_CONFIDENCES = ['high', 'medium', 'low'] as const;
export const analysisConfidenceSchema = z.enum(ANALYSIS_CONFIDENCES);
export type AnalysisConfidence = z.infer<typeof analysisConfidenceSchema>;

export const analysisIdSchema = z.uuid();
export const ANALYSIS_MAX_EVIDENCE = 32;
export const ANALYSIS_MAX_FINDINGS = 20;
export const ANALYSIS_MAX_UNKNOWNS = 12;
export const ANALYSIS_MAX_SOURCE_BYTES = 4 * 1024 * 1024;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const singleLine = (value: string): boolean =>
  !value.includes('\u0000') && !value.includes('\r') && !value.includes('\n');
const analysisText = (max: number) =>
  z.string().min(1).max(max).refine(nonBlank).refine(singleLine, 'expected a single line');

const evidenceIdSchema = z
  .string()
  .regex(/^ev-[a-z0-9][a-z0-9-]{0,47}$/, 'expected an analysis evidence id');
const findingIdSchema = z
  .string()
  .regex(/^fnd-[a-z0-9][a-z0-9-]{0,47}$/, 'expected an analysis finding id');

export const analysisEvidenceSchema = z
  .strictObject({
    id: evidenceIdSchema,
    path: repoRelativePathSchema,
    startLine: z.int().positive(),
    endLine: z.int().positive(),
    excerpt: z
      .string()
      .min(1)
      .max(4000)
      .refine((value) => !value.includes('\u0000'), 'excerpt cannot contain NUL'),
  })
  .refine((evidence) => evidence.endLine >= evidence.startLine, {
    error: 'evidence end line must not precede its start line',
    path: ['endLine'],
  });
export type AnalysisEvidence = z.infer<typeof analysisEvidenceSchema>;

export const analysisFindingSchema = z
  .strictObject({
    id: findingIdSchema,
    rank: z.int().positive(),
    statement: analysisText(500),
    label: analysisLabelSchema,
    confidence: analysisConfidenceSchema,
    evidenceIds: z.array(evidenceIdSchema).max(8),
    basis: analysisText(1000).optional(),
    nextProbe: analysisText(500).optional(),
  })
  .refine((finding) => new Set(finding.evidenceIds).size === finding.evidenceIds.length, {
    error: 'finding evidence ids must be unique',
    path: ['evidenceIds'],
  })
  .refine(
    (finding) =>
      finding.label === 'evidence'
        ? finding.evidenceIds.length > 0 && finding.basis === undefined
        : finding.label === 'inference'
          ? finding.evidenceIds.length > 0 && finding.basis !== undefined
          : true,
    {
      error:
        'evidence findings cite evidence without a basis; inferences cite evidence with a basis',
      path: ['label'],
    },
  );
export type AnalysisFinding = z.infer<typeof analysisFindingSchema>;

export const analysisUnknownSchema = z.strictObject({
  statement: analysisText(500),
  nextProbe: analysisText(500).optional(),
});
export type AnalysisUnknown = z.infer<typeof analysisUnknownSchema>;

export const analysisInputSchema = z.strictObject({
  question: analysisText(300),
  scope: z.array(repoRelativePathSchema).min(1).max(32),
  evidence: z.array(analysisEvidenceSchema).min(1).max(ANALYSIS_MAX_EVIDENCE),
  findings: z.array(analysisFindingSchema).min(1).max(ANALYSIS_MAX_FINDINGS),
  unknowns: z.array(analysisUnknownSchema).max(ANALYSIS_MAX_UNKNOWNS).default([]),
});
export type AnalysisInput = z.infer<typeof analysisInputSchema>;

const analysisArtifactBaseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  analysisId: analysisIdSchema,
  question: analysisText(300),
  scope: z.array(repoRelativePathSchema).min(1).max(32),
  evidence: z.array(analysisEvidenceSchema).min(1).max(ANALYSIS_MAX_EVIDENCE),
  findings: z.array(analysisFindingSchema).min(1).max(ANALYSIS_MAX_FINDINGS),
  unknowns: z.array(analysisUnknownSchema).max(ANALYSIS_MAX_UNKNOWNS),
  markdownSha256: sha256Schema,
  createdAt: utcTimestampSchema,
});

const addIssue = (
  context: z.RefinementCtx,
  path: readonly (string | number)[],
  message: string,
): void => {
  context.addIssue({ code: 'custom', path: [...path], message });
};

export const analysisArtifactSchema = analysisArtifactBaseSchema.superRefine(
  (artifact, context) => {
    const evidenceIds = artifact.evidence.map((evidence) => evidence.id);
    if (new Set(evidenceIds).size !== evidenceIds.length) {
      addIssue(context, ['evidence'], 'evidence ids must be unique');
    }
    const findingIds = artifact.findings.map((finding) => finding.id);
    if (new Set(findingIds).size !== findingIds.length) {
      addIssue(context, ['findings'], 'finding ids must be unique');
    }
    const knownEvidence = new Set(evidenceIds);
    const citedEvidence = new Set<string>();
    for (const [index, finding] of artifact.findings.entries()) {
      if (finding.rank !== index + 1) {
        addIssue(context, ['findings', index, 'rank'], 'findings must be ranked from 1');
      }
      for (const evidenceId of finding.evidenceIds) {
        if (!knownEvidence.has(evidenceId)) {
          addIssue(
            context,
            ['findings', index, 'evidenceIds'],
            'evidence reference does not resolve',
          );
        }
        citedEvidence.add(evidenceId);
      }
    }
    for (const evidence of artifact.evidence) {
      if (!citedEvidence.has(evidence.id)) {
        addIssue(context, ['evidence'], 'every evidence record must be cited by a finding');
      }
    }
  },
);
export type AnalysisArtifact = z.infer<typeof analysisArtifactSchema>;
