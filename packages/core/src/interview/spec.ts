import { INTERVIEW_DIMENSIONS, type InterviewQuestion, type InterviewSession } from './types.js';

const listOrNone = (items: readonly string[]): string =>
  items.length === 0 ? '- None recorded.' : items.map((item) => `- ${item}`).join('\n');

const questionBlock = (question: InterviewQuestion, index: number): string => {
  const updates =
    question.clarityUpdates
      ?.map((update) => `${update.dimension}=${update.clarity.toFixed(2)}`)
      .join(', ') ?? 'none';
  const revisit = question.revisitOf === undefined ? '' : ` (revisit of ${question.revisitOf})`;
  return [
    `### ${String(index)}. [${question.dimension}]${revisit} ${question.prompt}`,
    '',
    ...(question.options === undefined
      ? []
      : [
          ...question.options.map(
            (option, i) => `${String(i + 1)}. ${option}${i === 0 ? ' (Recommended)' : ''}`,
          ),
          '',
          question.rationale,
          '',
        ]),
    question.skippedAt === undefined
      ? `Answer: ${question.answer ?? '(unanswered)'}`
      : 'Skipped without a decision.',
    '',
    `Clarity updates: ${updates}`,
  ].join('\n');
};

/**
 * Deterministic Markdown for the persisted spec. It deliberately does not include its own digest:
 * the bytes are hashed after rendering, and a self-referential hash could not be verified.
 */
export const renderInterviewSpec = (session: InterviewSession): string => {
  const answered = session.questions.filter(
    (question) => question.answer !== undefined || question.skippedAt !== undefined,
  );
  const weights = INTERVIEW_DIMENSIONS.map(
    (dimension) =>
      `| ${dimension} | ${session.scoring.weights[dimension].toFixed(2)} | ${session.clarity[
        dimension
      ].toFixed(3)} | ${(
        session.scoring.weights[dimension] *
        (1 - session.clarity[dimension])
      ).toFixed(3)} |`,
  ).join('\n');
  const cap =
    session.capDecision === undefined
      ? ''
      : [
          '## Cap decision',
          '',
          session.capDecision === 'narrow'
            ? 'The brief must be narrowed in a new interview.'
            : 'Planning may continue only with the explicit assumptions below.',
          '',
        ].join('\n');
  const autoresearch =
    session.autoresearch === undefined
      ? ''
      : [
          '## Autoresearch contract',
          '',
          `- Evaluator: ${session.autoresearch.evaluator}`,
          `- Research artifact: ${session.autoresearch.researchArtifact}`,
          '',
        ].join('\n');
  const decisions =
    session.decisions.length === 0
      ? '- None recorded.'
      : session.decisions
          .map((entry) => `- ${entry.at} — ${entry.decision}: ${entry.rationale}`)
          .join('\n');
  const extras = [cap, autoresearch].filter((section) => section.length > 0);
  return [
    '# Grill Me Specification',
    '',
    `Status: ${session.status}`,
    `Profile: ${session.profile}`,
    `Ambiguity: ${session.ambiguity.toFixed(3)} / threshold ${session.scoring.threshold.toFixed(
      3,
    )} (${session.scoring.version})`,
    `Rounds: ${String(session.rounds)} / ${String(session.maxRounds)}`,
    `Spec artifact: ${session.spec?.path ?? '(pending)'}`,
    '',
    '## Brief',
    '',
    session.brief,
    '',
    '## Repository inspection',
    '',
    listOrNone(session.repository.facts),
    '',
    '## Clarity',
    '',
    '| Dimension | Weight | Clarity | Gap |',
    '| --- | --- | --- | --- |',
    weights,
    '',
    '## Questions and answers',
    '',
    answered.length === 0
      ? 'No answered questions.'
      : answered.map((question, index) => questionBlock(question, index + 1)).join('\n\n'),
    '',
    '## Acceptance criteria',
    '',
    listOrNone(session.acceptanceCriteria),
    '',
    '## Non-goals',
    '',
    listOrNone(session.nonGoals),
    '',
    ...extras.flatMap((section) => [section, '']),
    '## Assumptions',
    '',
    listOrNone(session.assumptions),
    '',
    '## Decision log',
    '',
    decisions,
    '',
  ].join('\n');
};
