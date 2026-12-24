import type { Clarity, InterviewDimension, InterviewQuestion, InterviewScoring } from './types.js';

const QUESTION_BANK: Readonly<Record<InterviewDimension, readonly string[]>> = {
  intent: [
    'What outcome should this work produce, and which observable user or system behavior proves it?',
    'Who needs that outcome, and what happens today without it?',
    'Which part of the desired outcome is optional or still uncertain?',
  ],
  scope: [
    'Which paths, components and platforms are in scope, and what is explicitly out of scope?',
    'What is the smallest useful slice that should ship first?',
    'Which adjacent work must not be changed in this task?',
  ],
  constraints: [
    'Which constraints are non-negotiable, such as permissions, compatibility, deadlines or cost?',
    'Which existing conventions, dependencies or policies must the solution preserve?',
    'What would make an otherwise correct solution unacceptable?',
  ],
  acceptance: [
    'What concrete checks or evidence will prove the work is complete?',
    'Which failure, edge or regression cases must the evidence cover?',
    'Who must independently review the result before it can be accepted?',
  ],
  dependencies: [
    'Which existing tasks, services or reviewers must land first?',
    'What can run in parallel, and where is the safe integration point?',
    'Which external dependency could block the work, and how should that be detected?',
  ],
};

const promptFor = (
  dimension: InterviewDimension,
  priorCount: number,
  revisitOf: InterviewQuestion | undefined,
): string => {
  const variants = QUESTION_BANK[dimension];
  const base =
    variants[Math.min(priorCount, variants.length - 1)] ?? 'What else should be clarified?';
  if (revisitOf === undefined) return base;
  return `Earlier you answered: "${revisitOf.answer?.trim().slice(0, 240) ?? '(no answer)'}". Revisit that assumption once: which part should change, and why? ${base}`;
};

export interface BuildQuestionRequest {
  readonly dimension: InterviewDimension;
  readonly round: number;
  readonly priorCount: number;
  readonly scoring: InterviewScoring;
  readonly clarity: Clarity;
  readonly revisitOf?: InterviewQuestion;
}

export const buildInterviewQuestion = (request: BuildQuestionRequest): InterviewQuestion => {
  const gap = request.scoring.weights[request.dimension] * (1 - request.clarity[request.dimension]);
  const rationale = `Highest weighted clarity gap: ${request.dimension} (weight ${String(
    request.scoring.weights[request.dimension],
  )}, remaining gap ${String(Math.round(gap * 1000) / 1000)}).`;
  const question: InterviewQuestion = {
    id: `q-${String(request.round)}${request.revisitOf === undefined ? '' : 'r'}`,
    round: request.round,
    dimension: request.dimension,
    prompt: promptFor(request.dimension, request.priorCount, request.revisitOf),
    rationale,
  };
  return request.revisitOf === undefined
    ? question
    : { ...question, revisitOf: request.revisitOf.id };
};
