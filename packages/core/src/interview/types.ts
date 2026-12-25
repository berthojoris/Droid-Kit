import { z } from 'zod';

import {
  absolutePathSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  repoRelativePathSchema,
  sha256Schema,
  utcTimestampSchema,
} from '../domain/index.js';

export const INTERVIEW_DIMENSIONS = [
  'intent',
  'scope',
  'constraints',
  'acceptance',
  'dependencies',
] as const;
export const interviewDimensionSchema = z.enum(INTERVIEW_DIMENSIONS);
export type InterviewDimension = z.infer<typeof interviewDimensionSchema>;

/**
 * Bumping the version is required whenever a weight or the scoring formula changes; sessions keep
 * the weights they started with so an old score can be reproduced after an upgrade.
 */
export const AMBIGUITY_SCORE_VERSION = 'dk-ambiguity-v1' as const;

export const CLARITY_WEIGHTS: Readonly<Record<InterviewDimension, number>> = {
  intent: 0.28,
  scope: 0.22,
  constraints: 0.18,
  acceptance: 0.2,
  dependencies: 0.12,
};

export const interviewProfileSchema = z.enum(['quick', 'standard', 'deep']);
export type InterviewProfile = z.infer<typeof interviewProfileSchema>;

export const INTERVIEW_PROFILES: Readonly<
  Record<InterviewProfile, { readonly maxRounds: number; readonly threshold: number }>
> = {
  quick: { maxRounds: 5, threshold: 0.3 },
  standard: { maxRounds: 12, threshold: 0.2 },
  deep: { maxRounds: 20, threshold: 0.15 },
};

const unitIntervalSchema = z.number().min(0).max(1);

export const claritySchema = z.strictObject({
  intent: unitIntervalSchema,
  scope: unitIntervalSchema,
  constraints: unitIntervalSchema,
  acceptance: unitIntervalSchema,
  dependencies: unitIntervalSchema,
});
export type Clarity = z.infer<typeof claritySchema>;

export const clarityUpdateSchema = z.strictObject({
  dimension: interviewDimensionSchema,
  clarity: unitIntervalSchema,
});
export type ClarityUpdate = z.infer<typeof clarityUpdateSchema>;

export const interviewScoringSchema = z
  .strictObject({
    version: z.literal(AMBIGUITY_SCORE_VERSION),
    weights: claritySchema,
    threshold: unitIntervalSchema,
  })
  .refine(
    (scoring) =>
      Math.abs(
        INTERVIEW_DIMENSIONS.reduce((sum, dimension) => sum + scoring.weights[dimension], 0) - 1,
      ) <= 1e-9,
    { error: 'clarity weights must sum to 1', path: ['weights'] },
  );
export type InterviewScoring = z.infer<typeof interviewScoringSchema>;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const noControlBreaks = (value: string): boolean =>
  !value.includes('\u0000') && !value.includes('\r') && !value.includes('\n');

export const parentSessionIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(noControlBreaks, 'expected a single-line session id');
export const interviewBriefSchema = z.string().min(1).max(20_000).refine(nonBlank);
export const interviewTextSchema = z.string().min(1).max(8192).refine(nonBlank);
export const interviewFactSchema = z.string().min(1).max(500).refine(nonBlank);
export const interviewAssumptionSchema = z.string().min(1).max(1000).refine(nonBlank);
export const interviewCriterionSchema = z.string().min(1).max(1000).refine(nonBlank);
export const interviewQuestionIdSchema = z.string().regex(/^q-[1-9]\d{0,2}r?$/);

export const autoresearchContractSchema = z.strictObject({
  evaluator: z.string().min(1).max(500).refine(nonBlank),
  researchArtifact: repoRelativePathSchema,
});
export type AutoresearchContract = z.infer<typeof autoresearchContractSchema>;

export const grillPresentationSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(2000),
  options: z
    .array(z.string().trim().min(1).max(500))
    .min(2)
    .max(5)
    .refine((options) => new Set(options).size === options.length, 'options must be distinct'),
  rationale: z.string().trim().min(1).max(500),
});

export const interviewQuestionSchema = z
  .strictObject({
    id: interviewQuestionIdSchema,
    round: positiveIntSchema,
    dimension: interviewDimensionSchema,
    prompt: z.string().min(1).max(2000),
    rationale: z.string().min(1).max(500),
    revisitOf: interviewQuestionIdSchema.optional(),
    options: grillPresentationSchema.shape.options.optional(),
    skippedAt: utcTimestampSchema.optional(),
    answer: interviewTextSchema.optional(),
    clarityUpdates: z.array(clarityUpdateSchema).min(1).max(5).optional(),
    answeredAt: utcTimestampSchema.optional(),
  })
  .refine(
    (question) =>
      !(question.skippedAt !== undefined && question.answer !== undefined) &&
      (question.answer === undefined) === (question.answeredAt === undefined) &&
      (question.answer === undefined) === (question.clarityUpdates === undefined),
    { error: 'an answered question requires answer, clarityUpdates and answeredAt together' },
  );
export type InterviewQuestion = z.infer<typeof interviewQuestionSchema>;

export const interviewBlockerSchema = z.strictObject({
  code: z.enum(['ambiguity-cap', 'ambiguity-narrowed']),
  message: z.string().min(1).max(500),
});
export type InterviewBlocker = z.infer<typeof interviewBlockerSchema>;

export const interviewCapDecisionSchema = z.enum(['narrow', 'accept-assumptions']);
export type InterviewCapDecision = z.infer<typeof interviewCapDecisionSchema>;

export const interviewDecisionSchema = z.strictObject({
  at: utcTimestampSchema,
  decision: z.string().min(1).max(300),
  rationale: z.string().min(1).max(800),
});
export type InterviewDecision = z.infer<typeof interviewDecisionSchema>;

export const interviewSpecSchema = z.strictObject({
  path: absolutePathSchema,
  sha256: sha256Schema,
  sizeBytes: nonNegativeIntSchema,
  writtenAt: utcTimestampSchema,
});
export type InterviewSpec = z.infer<typeof interviewSpecSchema>;

export const interviewStatusSchema = z.enum(['asking', 'ready', 'blocked', 'complete']);
export type InterviewStatus = z.infer<typeof interviewStatusSchema>;

const interviewSessionBaseSchema = z.strictObject({
  schemaVersion: z.literal(1),
  interviewId: z.uuid(),
  parentSessionId: parentSessionIdSchema,
  projectRoot: absolutePathSchema,
  profile: interviewProfileSchema,
  status: interviewStatusSchema,
  paused: z.boolean(),
  brief: interviewBriefSchema,
  repository: z.strictObject({
    facts: z.array(interviewFactSchema).min(1).max(20),
    inspectedAt: utcTimestampSchema,
  }),
  autoresearch: autoresearchContractSchema.optional(),
  scoring: interviewScoringSchema,
  clarity: claritySchema,
  ambiguity: unitIntervalSchema,
  rounds: nonNegativeIntSchema,
  maxRounds: positiveIntSchema,
  questions: z.array(interviewQuestionSchema).max(22),
  pendingQuestionId: interviewQuestionIdSchema.optional(),
  assumptions: z.array(interviewAssumptionSchema).max(20),
  acceptedAssumptions: z.array(interviewAssumptionSchema).max(20),
  acceptanceCriteria: z.array(interviewCriterionSchema).max(20),
  nonGoals: z.array(interviewCriterionSchema).max(20),
  capDecision: interviewCapDecisionSchema.optional(),
  blocker: interviewBlockerSchema.optional(),
  revisitUsed: z.boolean(),
  decisions: z.array(interviewDecisionSchema).max(100),
  spec: interviewSpecSchema.optional(),
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
});

export const isDimensionCovered = (
  session: z.infer<typeof interviewSessionBaseSchema>,
  dimension: InterviewDimension,
): boolean =>
  session.clarity[dimension] === 1 ||
  session.questions.some(
    (question) => question.dimension === dimension && question.answer !== undefined,
  );

export const interviewSessionSchema = interviewSessionBaseSchema
  .refine(
    (session) => (session.status === 'asking') === (session.pendingQuestionId !== undefined),
    { error: 'only an asking interview has a pending question', path: ['pendingQuestionId'] },
  )
  .refine(
    (session) =>
      session.rounds ===
      session.questions.filter(
        (question) => question.answer !== undefined || question.skippedAt !== undefined,
      ).length,
    { error: 'round count must equal answered and skipped questions', path: ['rounds'] },
  )
  .refine(
    (session) =>
      session.pendingQuestionId === undefined ||
      session.questions.some(
        (question) =>
          question.id === session.pendingQuestionId &&
          question.answer === undefined &&
          question.skippedAt === undefined,
      ),
    { error: 'pending question must be unanswered and present', path: ['pendingQuestionId'] },
  )
  .refine((session) => session.maxRounds === INTERVIEW_PROFILES[session.profile].maxRounds, {
    error: 'maxRounds does not match the interview profile',
    path: ['maxRounds'],
  })
  .refine(
    (session) => session.scoring.threshold === INTERVIEW_PROFILES[session.profile].threshold,
    { error: 'threshold does not match the interview profile', path: ['scoring', 'threshold'] },
  )
  .refine((session) => session.status !== 'complete' || session.spec !== undefined, {
    error: 'a complete interview requires a spec artifact',
    path: ['spec'],
  })
  .refine((session) => session.status !== 'complete' || session.acceptanceCriteria.length > 0, {
    error: 'a complete interview requires acceptance criteria',
    path: ['acceptanceCriteria'],
  })
  .refine((session) => session.status !== 'blocked' || session.blocker !== undefined, {
    error: 'a blocked interview requires a blocker',
    path: ['blocker'],
  })
  .refine(
    (session) =>
      session.status !== 'ready' ||
      session.capDecision === 'accept-assumptions' ||
      INTERVIEW_DIMENSIONS.every((dimension) => isDimensionCovered(session, dimension)),
    { error: 'a ready interview must cover every clarity dimension', path: ['questions'] },
  )
  .refine(
    (session) =>
      session.capDecision !== 'accept-assumptions' ||
      (session.acceptedAssumptions.length > 0 &&
        session.acceptedAssumptions.every((assumption) =>
          session.assumptions.includes(assumption),
        )),
    { error: 'accepted cap assumptions must be recorded in assumptions', path: ['assumptions'] },
  );
export type InterviewSession = z.infer<typeof interviewSessionSchema>;

export const createInterviewInputSchema = z.strictObject({
  parentSessionId: parentSessionIdSchema,
  projectRoot: absolutePathSchema,
  profile: interviewProfileSchema,
  brief: interviewBriefSchema,
  knownDimensions: z.array(interviewDimensionSchema).max(5).optional(),
  repoFacts: z.array(interviewFactSchema).min(1).max(20),
  autoresearch: autoresearchContractSchema.optional(),
});
export type CreateInterviewInput = z.infer<typeof createInterviewInputSchema>;

const turnFields = {
  parentSessionId: parentSessionIdSchema,
  questionId: interviewQuestionIdSchema,
  presentation: grillPresentationSchema.optional(),
};
export const answerInterviewInputSchema = z.union([
  z.strictObject({
    ...turnFields,
    answer: interviewTextSchema,
    clarityUpdates: z.array(clarityUpdateSchema).min(1).max(5),
  }),
  z.strictObject({ ...turnFields, skipped: z.literal(true) }),
]);
export type AnswerInterviewInput = z.infer<typeof answerInterviewInputSchema>;

export const revisitInterviewInputSchema = z.strictObject({
  parentSessionId: parentSessionIdSchema,
  questionId: interviewQuestionIdSchema,
});
export type RevisitInterviewInput = z.infer<typeof revisitInterviewInputSchema>;

export const pauseInterviewInputSchema = z.strictObject({
  parentSessionId: parentSessionIdSchema,
});
export type PauseInterviewInput = z.infer<typeof pauseInterviewInputSchema>;

export const resolveCapInputSchema = z
  .strictObject({
    parentSessionId: parentSessionIdSchema,
    decision: interviewCapDecisionSchema,
    assumptions: z.array(interviewAssumptionSchema).max(20).optional(),
  })
  .refine(
    (input) => input.decision !== 'accept-assumptions' || (input.assumptions?.length ?? 0) > 0,
    { error: 'accepting the cap requires explicit assumptions', path: ['assumptions'] },
  );
export type ResolveCapInput = z.infer<typeof resolveCapInputSchema>;

export const decisionInputSchema = z.strictObject({
  decision: z.string().min(1).max(300),
  rationale: z.string().min(1).max(800),
});
export type DecisionInput = z.infer<typeof decisionInputSchema>;

export const finalizeInterviewInputSchema = z.strictObject({
  parentSessionId: parentSessionIdSchema,
  acceptanceCriteria: z.array(interviewCriterionSchema).min(1).max(20),
  nonGoals: z.array(interviewCriterionSchema).max(20),
  assumptions: z.array(interviewAssumptionSchema).max(20),
  decisions: z.array(decisionInputSchema).max(20),
});
export type FinalizeInterviewInput = z.infer<typeof finalizeInterviewInputSchema>;
