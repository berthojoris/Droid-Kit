import { z } from 'zod';

import { utcTimestampSchema, sha256Schema } from '../domain/primitives.js';

export const VISUAL_VIEWPORT_MAX = 8192;
export const VISUAL_MAX_ITERATIONS = 5;

export const visualViewportSchema = z.strictObject({
  width: z.number().int().min(100).max(VISUAL_VIEWPORT_MAX),
  height: z.number().int().min(100).max(VISUAL_VIEWPORT_MAX),
  deviceScaleFactor: z.number().min(0.5).max(4).default(1),
});
export type VisualViewport = z.infer<typeof visualViewportSchema>;

export const visualMaskRegionSchema = z.strictObject({
  id: z.string().min(1).max(64),
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
  justification: z.string().min(5).max(300),
});
export type VisualMaskRegion = z.infer<typeof visualMaskRegionSchema>;

export const visualReferenceConsentSchema = z.strictObject({
  referenceId: z.string().min(1).max(128),
  sourceKind: z.enum(['screenshot', 'mockup', 'url', 'design-export']),
  owner: z.string().min(1).max(128),
  approved: z.boolean(),
  approvedBy: z.string().min(1).max(128).optional(),
  approvedAt: utcTimestampSchema.optional(),
  sha256: sha256Schema,
  viewport: visualViewportSchema,
  interactionStates: z.array(z.string().min(1).max(64)).max(20).default([]),
  masks: z.array(visualMaskRegionSchema).max(20).default([]),
});
export type VisualReferenceConsent = z.infer<typeof visualReferenceConsentSchema>;

export const visualThresholdContractSchema = z.strictObject({
  maxPixelDiffRatio: z.number().min(0).max(1),
  calibratedFromRuns: z.number().int().min(2).max(20),
  calibrationMaxNoise: z.number().min(0).max(1),
  requireSemanticChecks: z.boolean().default(true),
  requireAccessibilityChecks: z.boolean().default(true),
});
export type VisualThresholdContract = z.infer<typeof visualThresholdContractSchema>;

export const visualSemanticCheckSchema = z.strictObject({
  id: z.string().min(1).max(64),
  kind: z.enum(['layout', 'interaction', 'keyboard', 'contrast', 'reflow', 'reduced-motion']),
  passed: z.boolean(),
  detail: z.string().max(500).optional(),
});
export type VisualSemanticCheck = z.infer<typeof visualSemanticCheckSchema>;

export const visualDiffMeasurementSchema = z.strictObject({
  candidateSha256: sha256Schema,
  referenceSha256: sha256Schema,
  diffSha256: sha256Schema.optional(),
  viewport: visualViewportSchema,
  mismatchedPixels: z.number().int().min(0),
  totalPixels: z.number().int().min(1),
  diffRatio: z.number().min(0).max(1),
  maskedPixels: z.number().int().min(0).default(0),
  commitSha: z.string().min(7).max(64),
  measuredAt: utcTimestampSchema,
});
export type VisualDiffMeasurement = z.infer<typeof visualDiffMeasurementSchema>;

export const visualVerdictSchema = z.enum(['pass', 'fail', 'blocked']);
export type VisualVerdict = z.infer<typeof visualVerdictSchema>;

export const visualEvaluationResultSchema = z.strictObject({
  referenceId: z.string().min(1).max(128),
  iteration: z.number().int().min(1).max(VISUAL_MAX_ITERATIONS),
  verdict: visualVerdictSchema,
  reasons: z.array(z.string().min(1).max(500)),
  measurement: visualDiffMeasurementSchema.optional(),
  semanticChecks: z.array(visualSemanticCheckSchema),
  evaluatedAt: utcTimestampSchema,
});
export type VisualEvaluationResult = z.infer<typeof visualEvaluationResultSchema>;
