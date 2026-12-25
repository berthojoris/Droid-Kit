import { z } from 'zod';

import { utcTimestampSchema, sha256Schema } from '../domain/primitives.js';

export const AUTORESEARCH_MAX_ROUNDS = 5;

export const autoresearchValidatorModeSchema = z.enum(['script', 'architect']);
export type AutoresearchValidatorMode = z.infer<typeof autoresearchValidatorModeSchema>;

export const autoresearchCitationSchema = z.strictObject({
  id: z.string().min(1).max(64),
  url: z.url().max(512),
  title: z.string().min(1).max(200),
  contentSha256: sha256Schema,
  accessedAt: utcTimestampSchema,
  primary: z.boolean(),
});
export type AutoresearchCitation = z.infer<typeof autoresearchCitationSchema>;

export const autoresearchRoundContractSchema = z.strictObject({
  researchId: z.string().min(1).max(128),
  question: z.string().min(5).max(1000),
  deliverablePath: z.string().min(1).max(256),
  validatorMode: autoresearchValidatorModeSchema,
  authorId: z.string().min(1).max(128),
  maxRounds: z.number().int().min(1).max(AUTORESEARCH_MAX_ROUNDS).default(AUTORESEARCH_MAX_ROUNDS),
  requirePrimaryCitation: z.boolean().default(true),
});
export type AutoresearchRoundContract = z.infer<typeof autoresearchRoundContractSchema>;

export const autoresearchValidatorVerdictSchema = z.strictObject({
  mode: autoresearchValidatorModeSchema,
  status: z.enum(['pass', 'fail', 'unknown', 'blocked']),
  validatorId: z.string().min(1).max(128),
  artifactSha256: sha256Schema,
  exitCode: z.number().int().nullable().optional(),
  summary: z.string().max(500),
  checkedAt: utcTimestampSchema,
});
export type AutoresearchValidatorVerdict = z.infer<typeof autoresearchValidatorVerdictSchema>;

export const autoresearchResultSchema = z.strictObject({
  researchId: z.string().min(1).max(128),
  round: z.number().int().min(1).max(AUTORESEARCH_MAX_ROUNDS),
  verdict: z.enum(['pass', 'fail', 'blocked']),
  artifactSha256: sha256Schema,
  citations: z.array(autoresearchCitationSchema),
  reasons: z.array(z.string().min(1).max(500)),
  validatorVerdict: autoresearchValidatorVerdictSchema.optional(),
  evaluatedAt: utcTimestampSchema,
});
export type AutoresearchResult = z.infer<typeof autoresearchResultSchema>;
