import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { z } from 'zod';

import { sha256Hex } from '../state/canonical.js';

import { InterviewError } from './errors.js';
import { interviewArtifacts } from './paths.js';
import { buildInterviewQuestion } from './questions.js';
import { nextAmbiguousDimension, scoreClarity } from './scoring.js';
import { renderInterviewSpec } from './spec.js';
import {
  AMBIGUITY_SCORE_VERSION,
  CLARITY_WEIGHTS,
  INTERVIEW_DIMENSIONS,
  INTERVIEW_PROFILES,
  answerInterviewInputSchema,
  createInterviewInputSchema,
  finalizeInterviewInputSchema,
  interviewSessionSchema,
  isDimensionCovered,
  pauseInterviewInputSchema,
  resolveCapInputSchema,
  revisitInterviewInputSchema,
  type AnswerInterviewInput,
  type Clarity,
  type ClarityUpdate,
  type CreateInterviewInput,
  type FinalizeInterviewInput,
  type InterviewDecision,
  type InterviewQuestion,
  type InterviewSession,
  type PauseInterviewInput,
  type ResolveCapInput,
  type RevisitInterviewInput,
} from './types.js';

const ZERO_CLARITY: Clarity = {
  intent: 0,
  scope: 0,
  constraints: 0,
  acceptance: 0,
  dependencies: 0,
};

const invalid = (message: string): never => {
  throw new InterviewError('invalid-input', message);
};

const parseInput = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; ');
    return invalid(details);
  }
  return parsed.data;
};

const requireNow = (now: Date): string => {
  if (Number.isNaN(now.getTime())) invalid('clock returned an invalid date');
  return now.toISOString();
};

const parseSession = (raw: unknown): InterviewSession => {
  const parsed = interviewSessionSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; ');
    throw new InterviewError('state-invalid', `interview state is invalid: ${details}`);
  }
  const session = parsed.data;
  const expected = scoreClarity(session.scoring, session.clarity);
  if (Math.abs(expected - session.ambiguity) > 1e-9) {
    throw new InterviewError('state-invalid', 'stored ambiguity does not match the recorded score');
  }
  if (Date.parse(session.updatedAt) < Date.parse(session.createdAt)) {
    throw new InterviewError('state-invalid', 'updatedAt precedes createdAt');
  }
  if (new Set(session.questions.map((question) => question.id)).size !== session.questions.length) {
    throw new InterviewError('state-invalid', 'question ids must be unique');
  }
  const accepted =
    (session.ambiguity <= session.scoring.threshold &&
      INTERVIEW_DIMENSIONS.every((dimension) => isDimensionCovered(session, dimension))) ||
    session.capDecision === 'accept-assumptions';
  if ((session.status === 'ready' || session.status === 'complete') && !accepted) {
    throw new InterviewError(
      'state-invalid',
      'an unresolved interview cannot be ready or complete without accepted assumptions',
    );
  }
  if (session.status === 'blocked' && (session.rounds < session.maxRounds || accepted)) {
    throw new InterviewError('state-invalid', 'a blocked interview must be unresolved at its cap');
  }
  return session;
};

export const parseInterviewSession = (raw: unknown): InterviewSession => parseSession(raw);

const assertParent = (session: InterviewSession, parentSessionId: string): void => {
  if (session.parentSessionId !== parentSessionId) {
    throw new InterviewError('parent-mismatch', 'interview belongs to a different parent session');
  }
};

const assertMutable = (session: InterviewSession): void => {
  if (session.paused) {
    throw new InterviewError('invalid-transition', 'interview is paused');
  }
  if (session.status === 'complete') {
    throw new InterviewError('invalid-transition', 'interview is already complete');
  }
};

const decision = (at: string, label: string, rationale: string): InterviewDecision => ({
  at,
  decision: label,
  rationale,
});

const withoutPending = (session: InterviewSession): InterviewSession => {
  const next = { ...session };
  delete next.pendingQuestionId;
  return next;
};

const withoutBlocker = (session: InterviewSession): InterviewSession => {
  const next = { ...session };
  delete next.blocker;
  return next;
};

const askNext = (session: InterviewSession, at: string): InterviewSession => {
  if (session.rounds >= session.maxRounds) {
    throw new InterviewError('state-invalid', 'cannot ask beyond the profile round cap');
  }
  const open = INTERVIEW_DIMENSIONS.filter((dimension) => !isDimensionCovered(session, dimension));
  const unasked = open.find(
    (dimension) => !session.questions.some((q) => q.dimension === dimension),
  );
  const dimension = unasked ?? open[0] ?? nextAmbiguousDimension(session.scoring, session.clarity);
  const priorCount = session.questions.filter(
    (question) => question.dimension === dimension,
  ).length;
  const question = buildInterviewQuestion({
    dimension,
    round: session.rounds + 1,
    priorCount,
    scoring: session.scoring,
    clarity: session.clarity,
  });
  return parseSession({
    ...withoutBlocker(session),
    status: 'asking',
    questions: [...session.questions, question],
    pendingQuestionId: question.id,
    updatedAt: at,
  });
};

const settle = (session: InterviewSession, at: string): InterviewSession => {
  const ambiguity = scoreClarity(session.scoring, session.clarity);
  const allDimensionsCovered = INTERVIEW_DIMENSIONS.every((dimension) =>
    isDimensionCovered(session, dimension),
  );
  const base = {
    ...session,
    ambiguity,
    updatedAt: at,
  };
  if (ambiguity <= session.scoring.threshold && allDimensionsCovered) {
    return parseSession({
      ...withoutPending(withoutBlocker(base)),
      status: 'ready',
      decisions: [
        ...base.decisions,
        decision(
          at,
          'ambiguity threshold met',
          `Score ${String(ambiguity)} is at or below ${String(session.scoring.threshold)}.`,
        ),
      ],
    });
  }
  if (session.rounds >= session.maxRounds) {
    return parseSession({
      ...withoutPending(base),
      status: 'blocked',
      blocker: {
        code: 'ambiguity-cap',
        message:
          'The ambiguity cap was reached. Narrow the brief or accept explicit assumptions before planning.',
      },
      decisions: [
        ...base.decisions,
        decision(
          at,
          'ambiguity cap reached',
          `Score ${String(ambiguity)} with unresolved decisions after ${String(session.rounds)} rounds.`,
        ),
      ],
    });
  }
  return askNext(base, at);
};

export interface FinalizedInterview {
  readonly session: InterviewSession;
  readonly markdown: string;
}

export const createInterview = (
  raw: unknown,
  now: Date,
  newId: () => string = randomUUID,
): InterviewSession => {
  const at = requireNow(now);
  const input: CreateInterviewInput = parseInput(createInterviewInputSchema, raw);
  const id = z.uuid().safeParse(newId());
  if (!id.success) return invalid('interview id generator did not return a UUID');
  const limits = INTERVIEW_PROFILES[input.profile];
  const scoring = {
    version: AMBIGUITY_SCORE_VERSION,
    weights: CLARITY_WEIGHTS,
    threshold: limits.threshold,
  } as const;
  const clarity = { ...ZERO_CLARITY };
  for (const dimension of input.knownDimensions ?? []) clarity[dimension] = 1;
  const base: InterviewSession = {
    schemaVersion: 1,
    interviewId: id.data,
    parentSessionId: input.parentSessionId,
    projectRoot: path.normalize(input.projectRoot),
    profile: input.profile,
    status: 'asking',
    paused: false,
    brief: input.brief,
    repository: { facts: input.repoFacts, inspectedAt: at },
    ...(input.autoresearch === undefined ? {} : { autoresearch: input.autoresearch }),
    scoring,
    clarity,
    ambiguity: scoreClarity(scoring, clarity),
    rounds: 0,
    maxRounds: limits.maxRounds,
    questions: [],
    assumptions: [],
    acceptedAssumptions: [],
    acceptanceCriteria: [],
    nonGoals: [],
    revisitUsed: false,
    decisions: [
      decision(
        at,
        `profile ${input.profile}`,
        `At most ${String(limits.maxRounds)} rounds; ambiguity threshold ${String(limits.threshold)}.`,
      ),
    ],
    createdAt: at,
    updatedAt: at,
  };
  return settle(base, at);
};

export const recordInterviewAnswer = (
  raw: unknown,
  session: InterviewSession,
  now: Date,
): InterviewSession => {
  const at = requireNow(now);
  const input: AnswerInterviewInput = parseInput(answerInterviewInputSchema, raw);
  assertParent(session, input.parentSessionId);
  assertMutable(session);
  if (session.status !== 'asking' || session.pendingQuestionId === undefined) {
    throw new InterviewError('invalid-transition', 'interview is not asking a question');
  }
  if (session.pendingQuestionId !== input.questionId) {
    throw new InterviewError('invalid-transition', 'answer does not match the pending question');
  }
  const question = session.questions.find((candidate) => candidate.id === input.questionId);
  if (question === undefined || question.answer !== undefined) {
    throw new InterviewError('invalid-transition', 'pending question is not answerable');
  }
  if ('skipped' in input) {
    return settle(
      {
        ...session,
        rounds: session.rounds + 1,
        questions: session.questions.map((candidate) =>
          candidate.id === question.id
            ? { ...candidate, ...input.presentation, skippedAt: at }
            : candidate,
        ),
      },
      at,
    );
  }
  const seen = new Set<string>();
  const allowDecrease = question.revisitOf !== undefined;
  for (const update of input.clarityUpdates) {
    if (seen.has(update.dimension)) invalid('clarity updates must not repeat a dimension');
    seen.add(update.dimension);
    if (!allowDecrease && update.clarity < session.clarity[update.dimension]) {
      throw new InterviewError(
        'invalid-transition',
        `clarity for ${update.dimension} cannot decrease`,
      );
    }
  }
  const clarity = applyUpdates(session.clarity, input.clarityUpdates, allowDecrease);
  const answered: InterviewQuestion = {
    ...question,
    ...input.presentation,
    answer: input.answer,
    clarityUpdates: input.clarityUpdates,
    answeredAt: at,
  };
  const advanced = settle(
    {
      ...session,
      clarity,
      questions: session.questions.map((candidate) =>
        candidate.id === question.id ? answered : candidate,
      ),
      rounds: session.rounds + 1,
      pendingQuestionId: question.id,
      updatedAt: at,
    },
    at,
  );
  return advanced;
};

const applyUpdates = (
  clarity: Clarity,
  updates: readonly ClarityUpdate[],
  allowDecrease: boolean,
): Clarity => {
  const next: Clarity = { ...clarity };
  for (const update of updates) {
    next[update.dimension] = allowDecrease
      ? update.clarity
      : Math.max(next[update.dimension], update.clarity);
  }
  return next;
};

export const revisitInterviewQuestion = (
  raw: unknown,
  session: InterviewSession,
  now: Date,
): InterviewSession => {
  const at = requireNow(now);
  const input: RevisitInterviewInput = parseInput(revisitInterviewInputSchema, raw);
  assertParent(session, input.parentSessionId);
  assertMutable(session);
  if (session.revisitUsed) {
    throw new InterviewError('invalid-transition', 'the one allowed assumption revisit was used');
  }
  if (session.status !== 'asking' && session.status !== 'ready') {
    throw new InterviewError('invalid-transition', 'interview is not revisitable');
  }
  if (session.rounds >= session.maxRounds) {
    throw new InterviewError('invalid-transition', 'revisiting would exceed the round cap');
  }
  const target = session.questions.find(
    (question) => question.id === input.questionId && question.answer !== undefined,
  );
  if (target === undefined) {
    throw new InterviewError('invalid-transition', 'revisit target must be an answered question');
  }
  const kept = session.questions.filter((question) => question.id !== session.pendingQuestionId);
  const priorCount = kept.filter((question) => question.dimension === target.dimension).length;
  const question = buildInterviewQuestion({
    dimension: target.dimension,
    round: session.rounds + 1,
    priorCount,
    scoring: session.scoring,
    clarity: session.clarity,
    revisitOf: target,
  });
  return parseSession({
    ...withoutBlocker(session),
    status: 'asking',
    questions: [...kept, question],
    pendingQuestionId: question.id,
    revisitUsed: true,
    updatedAt: at,
    decisions: [
      ...session.decisions,
      decision(at, 'assumption revisited once', `Revisited question ${target.id}.`),
    ],
  });
};

export const pauseInterview = (
  raw: unknown,
  session: InterviewSession,
  now: Date,
): InterviewSession => {
  const at = requireNow(now);
  const input: PauseInterviewInput = parseInput(pauseInterviewInputSchema, raw);
  assertParent(session, input.parentSessionId);
  if (session.paused) {
    throw new InterviewError('invalid-transition', 'interview is already paused');
  }
  if (session.status === 'complete') {
    throw new InterviewError('invalid-transition', 'interview is already complete');
  }
  return parseSession({ ...session, paused: true, updatedAt: at });
};

export const resumeInterview = (
  raw: unknown,
  session: InterviewSession,
  now: Date,
): InterviewSession => {
  const at = requireNow(now);
  const input: PauseInterviewInput = parseInput(pauseInterviewInputSchema, raw);
  assertParent(session, input.parentSessionId);
  if (!session.paused) {
    throw new InterviewError('invalid-transition', 'interview is not paused');
  }
  return parseSession({ ...session, paused: false, updatedAt: at });
};

export const resolveInterviewCap = (
  raw: unknown,
  session: InterviewSession,
  now: Date,
): InterviewSession => {
  const at = requireNow(now);
  const input: ResolveCapInput = parseInput(resolveCapInputSchema, raw);
  assertParent(session, input.parentSessionId);
  assertMutable(session);
  if (session.status !== 'blocked' || session.blocker?.code !== 'ambiguity-cap') {
    throw new InterviewError('invalid-transition', 'interview has no unresolved ambiguity cap');
  }
  if (input.decision === 'narrow') {
    return parseSession({
      ...session,
      capDecision: 'narrow',
      blocker: {
        code: 'ambiguity-narrowed',
        message: 'Narrow the brief and start a new interview before planning.',
      },
      updatedAt: at,
      decisions: [
        ...session.decisions,
        decision(at, 'cap decision: narrow', 'The brief must be narrowed in a new interview.'),
      ],
    });
  }
  const assumptions = [...new Set([...session.assumptions, ...(input.assumptions ?? [])])];
  return parseSession({
    ...withoutBlocker(session),
    status: 'ready',
    capDecision: 'accept-assumptions',
    assumptions,
    acceptedAssumptions: [
      ...new Set([...session.acceptedAssumptions, ...(input.assumptions ?? [])]),
    ],
    updatedAt: at,
    decisions: [
      ...session.decisions,
      decision(
        at,
        'cap decision: explicit assumptions',
        `${String(input.assumptions?.length ?? 0)} assumption(s) accepted despite ambiguity.`,
      ),
    ],
  });
};

export const finalizeInterview = (
  raw: unknown,
  session: InterviewSession,
  now: Date,
): FinalizedInterview => {
  const at = requireNow(now);
  const input: FinalizeInterviewInput = parseInput(finalizeInterviewInputSchema, raw);
  assertParent(session, input.parentSessionId);
  assertMutable(session);
  if (session.status !== 'ready') {
    throw new InterviewError('not-ready', 'interview is not ready for a spec artifact');
  }
  const acceptedByCap = session.capDecision === 'accept-assumptions';
  if (session.ambiguity > session.scoring.threshold && !acceptedByCap) {
    throw new InterviewError('not-ready', 'ambiguity is above the profile threshold');
  }
  if (acceptedByCap && session.acceptedAssumptions.length === 0) {
    throw new InterviewError('not-ready', 'accepted assumptions are missing');
  }
  const artifacts = interviewArtifacts(session.projectRoot, session.interviewId);
  const assumptions = [...new Set([...session.assumptions, ...input.assumptions])];
  const decisions = [
    ...session.decisions,
    ...input.decisions.map((entry) => decision(at, entry.decision, entry.rationale)),
    decision(
      at,
      'spec finalized',
      `${String(input.acceptanceCriteria.length)} acceptance criteria and ${String(input.nonGoals.length)} non-goals recorded.`,
    ),
  ];
  const spec = {
    path: artifacts.specPath,
    sha256: '0'.repeat(64),
    sizeBytes: 0,
    writtenAt: at,
  } as const;
  const draft: InterviewSession = {
    ...session,
    status: 'complete',
    assumptions,
    acceptanceCriteria: input.acceptanceCriteria,
    nonGoals: input.nonGoals,
    decisions,
    spec,
    updatedAt: at,
  };
  const markdown = renderInterviewSpec(draft);
  const sizeBytes = Buffer.byteLength(markdown, 'utf8');
  const finalized: InterviewSession = {
    ...draft,
    spec: {
      ...spec,
      sha256: sha256Hex(markdown),
      sizeBytes,
    },
  };
  return { session: parseSession(finalized), markdown };
};

export const assertInterviewParent = (session: InterviewSession, parentSessionId: string): void => {
  assertParent(session, parentSessionId);
};
