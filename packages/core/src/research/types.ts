import { z } from 'zod';

import { sha256Schema, utcTimestampSchema } from '../domain/index.js';

export const RESEARCH_SOURCE_KINDS = [
  'official-docs',
  'upstream-source',
  'release-notes',
  'standard',
  'maintainer-guidance',
  'third-party-summary',
] as const;
export const researchSourceKindSchema = z.enum(RESEARCH_SOURCE_KINDS);
export type ResearchSourceKind = z.infer<typeof researchSourceKindSchema>;

const PRIMARY_SOURCE_KINDS = new Set<ResearchSourceKind>([
  'official-docs',
  'upstream-source',
  'release-notes',
  'standard',
  'maintainer-guidance',
]);

export const isPrimaryResearchSourceKind = (kind: ResearchSourceKind): boolean =>
  PRIMARY_SOURCE_KINDS.has(kind);

export const RESEARCH_CONFIDENCES = ['high', 'medium', 'low'] as const;
export const researchConfidenceSchema = z.enum(RESEARCH_CONFIDENCES);
export type ResearchConfidence = z.infer<typeof researchConfidenceSchema>;

export const RESEARCH_HANDOFF_TARGETS = ['plan', 'ralplan'] as const;
export const researchHandoffTargetSchema = z.enum(RESEARCH_HANDOFF_TARGETS);
export type ResearchHandoffTarget = z.infer<typeof researchHandoffTargetSchema>;

export const RESEARCH_DEFAULT_MAX_AGE_DAYS = 730;
export const RESEARCH_MAX_SOURCES = 8;
export const RESEARCH_MAX_FINDINGS = 12;
export const researchIdSchema = z.uuid();

const nonBlank = (value: string): boolean => value.trim().length > 0;
const noControlBreaks = (value: string): boolean =>
  !value.includes('\u0000') && !value.includes('\r') && !value.includes('\n');

const researchTextSchema = (max: number) =>
  z.string().min(1).max(max).refine(nonBlank).refine(noControlBreaks, 'expected a single line');
const researchQuestionSchema = researchTextSchema(300);
const researchStatementSchema = researchTextSchema(300);
const researchRecommendationTextSchema = researchTextSchema(500);
const researchLimitationSchema = researchTextSchema(300);
const researchRepoContextSchema = researchTextSchema(300);

const sourceIdSchema = z
  .string()
  .regex(/^src-[a-z0-9][a-z0-9-]{0,47}$/, 'expected a research source id');
const findingIdSchema = z
  .string()
  .regex(/^fnd-[a-z0-9][a-z0-9-]{0,47}$/, 'expected a research finding id');

const researchUrlSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === 'https:' &&
        url.hostname !== '' &&
        url.username === '' &&
        url.password === '' &&
        !/[\s<>]/.test(value) &&
        !value.includes('\\')
      );
    } catch {
      return false;
    }
  }, 'expected a public https source URL without credentials');

export const researchSourceSchema = z.strictObject({
  id: sourceIdSchema,
  kind: researchSourceKindSchema,
  title: researchTextSchema(200),
  url: researchUrlSchema,
  publisher: researchTextSchema(120),
  version: researchTextSchema(80).optional(),
  publishedAt: utcTimestampSchema.optional(),
  accessedAt: utcTimestampSchema,
  contentSha256: sha256Schema,
  quote: researchTextSchema(500).optional(),
});
export type ResearchSource = z.infer<typeof researchSourceSchema>;

export const researchFindingSchema = z
  .strictObject({
    id: findingIdSchema,
    statement: researchStatementSchema,
    citations: z.array(sourceIdSchema).min(1).max(4),
    confidence: researchConfidenceSchema,
  })
  .refine((finding) => new Set(finding.citations).size === finding.citations.length, {
    error: 'finding citations must be unique',
    path: ['citations'],
  });
export type ResearchFinding = z.infer<typeof researchFindingSchema>;

export const researchRecommendationSchema = z
  .strictObject({
    text: researchRecommendationTextSchema,
    citations: z.array(sourceIdSchema).min(1).max(4),
    confidence: researchConfidenceSchema,
  })
  .refine(
    (recommendation) => new Set(recommendation.citations).size === recommendation.citations.length,
    {
      error: 'recommendation citations must be unique',
      path: ['citations'],
    },
  );
export type ResearchRecommendation = z.infer<typeof researchRecommendationSchema>;

export const researchInputSchema = z.strictObject({
  question: researchQuestionSchema,
  repoContext: z.array(researchRepoContextSchema).max(8).default([]),
  sources: z.array(researchSourceSchema).min(1).max(RESEARCH_MAX_SOURCES),
  findings: z.array(researchFindingSchema).min(1).max(RESEARCH_MAX_FINDINGS),
  recommendation: researchRecommendationSchema,
  limitations: z.array(researchLimitationSchema).min(1).max(8),
  maxSourceAgeDays: z.int().min(1).max(3650).optional(),
  handoffTarget: researchHandoffTargetSchema,
});
export type ResearchInput = z.infer<typeof researchInputSchema>;

export const researchFreshnessSchema = z.strictObject({
  assessedAt: utcTimestampSchema,
  maxAgeDays: z.int().min(1).max(3650),
  staleSourceIds: z.array(sourceIdSchema).max(RESEARCH_MAX_SOURCES),
  undatedSourceIds: z.array(sourceIdSchema).max(RESEARCH_MAX_SOURCES),
});
export type ResearchFreshness = z.infer<typeof researchFreshnessSchema>;

export const researchHandoffSchema = z.strictObject({
  target: researchHandoffTargetSchema,
  source: z.literal('best-practice-research'),
  status: z.literal('ready'),
  executionAuthorized: z.literal(false),
  evidenceSha256: sha256Schema,
});
export type ResearchHandoff = z.infer<typeof researchHandoffSchema>;

const researchArtifactBaseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  researchId: researchIdSchema,
  status: z.literal('complete'),
  question: researchQuestionSchema,
  repoContext: z.array(researchRepoContextSchema).max(8),
  sources: z.array(researchSourceSchema).min(1).max(RESEARCH_MAX_SOURCES),
  findings: z.array(researchFindingSchema).min(1).max(RESEARCH_MAX_FINDINGS),
  recommendation: researchRecommendationSchema,
  limitations: z.array(researchLimitationSchema).min(1).max(8),
  freshness: researchFreshnessSchema,
  handoff: researchHandoffSchema,
  markdownSha256: sha256Schema,
  createdAt: utcTimestampSchema,
});

const DAY_MS = 86_400_000;

const addIssue = (
  context: z.RefinementCtx,
  path: readonly (string | number)[],
  message: string,
): void => {
  context.addIssue({ code: 'custom', path: [...path], message });
};

export const researchArtifactSchema = researchArtifactBaseSchema.superRefine(
  (artifact, context) => {
    const sourceIds = artifact.sources.map((source) => source.id);
    if (new Set(sourceIds).size !== sourceIds.length) {
      addIssue(context, ['sources'], 'source ids must be unique');
    }
    const sourceUrls = artifact.sources.map((source) => source.url);
    if (new Set(sourceUrls).size !== sourceUrls.length) {
      addIssue(context, ['sources'], 'source URLs must be unique');
    }
    const findingIds = artifact.findings.map((finding) => finding.id);
    if (new Set(findingIds).size !== findingIds.length) {
      addIssue(context, ['findings'], 'finding ids must be unique');
    }
    const sourceById = new Map(artifact.sources.map((source) => [source.id, source]));
    const primaryIds = new Set(
      artifact.sources
        .filter((source) => isPrimaryResearchSourceKind(source.kind))
        .map((source) => source.id),
    );
    if (primaryIds.size === 0) {
      addIssue(context, ['sources'], 'research requires at least one official or upstream source');
    }

    const citedIds = new Set<string>();
    for (const [index, finding] of artifact.findings.entries()) {
      for (const citation of finding.citations) {
        if (!sourceById.has(citation)) {
          addIssue(
            context,
            ['findings', index, 'citations'],
            'citation does not resolve to a source',
          );
        }
        citedIds.add(citation);
      }
      if (!finding.citations.some((citation) => primaryIds.has(citation))) {
        addIssue(
          context,
          ['findings', index, 'citations'],
          'each finding must cite an official or upstream source',
        );
      }
    }
    for (const citation of artifact.recommendation.citations) {
      if (!sourceById.has(citation)) {
        addIssue(context, ['recommendation', 'citations'], 'citation does not resolve to a source');
      }
      citedIds.add(citation);
    }
    if (!artifact.recommendation.citations.some((citation) => primaryIds.has(citation))) {
      addIssue(
        context,
        ['recommendation', 'citations'],
        'the recommendation must cite an official or upstream source',
      );
    }
    for (const source of artifact.sources) {
      if (!citedIds.has(source.id)) {
        addIssue(context, ['sources'], 'every source must be cited by a finding or recommendation');
      }
      if (
        source.publishedAt !== undefined &&
        Date.parse(source.publishedAt) > Date.parse(source.accessedAt)
      ) {
        addIssue(context, ['sources'], 'source publication must not follow its access time');
      }
      if (Date.parse(source.accessedAt) > Date.parse(artifact.createdAt)) {
        addIssue(context, ['sources'], 'source access time must not follow research creation');
      }
    }

    const createdAt = Date.parse(artifact.createdAt);
    const expectedStale = artifact.sources
      .filter((source) => {
        if (source.publishedAt === undefined) return false;
        return createdAt - Date.parse(source.publishedAt) > artifact.freshness.maxAgeDays * DAY_MS;
      })
      .map((source) => source.id);
    const expectedUndated = artifact.sources
      .filter((source) => source.publishedAt === undefined)
      .map((source) => source.id);
    if (
      artifact.freshness.assessedAt !== artifact.createdAt ||
      artifact.freshness.staleSourceIds.join(',') !== expectedStale.join(',') ||
      artifact.freshness.undatedSourceIds.join(',') !== expectedUndated.join(',')
    ) {
      addIssue(context, ['freshness'], 'freshness flags must match the source dates');
    }
    if (artifact.handoff.evidenceSha256 !== artifact.markdownSha256) {
      addIssue(context, ['handoff', 'evidenceSha256'], 'handoff must bind the research Markdown');
    }
  },
);
export type ResearchArtifact = z.infer<typeof researchArtifactSchema>;
