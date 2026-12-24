import {
  INTERVIEW_DIMENSIONS,
  type Clarity,
  type InterviewDimension,
  type InterviewScoring,
} from './types.js';

const roundScore = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

/**
 * Heuristic ambiguity in [0, 1], not a probability. Each dimension contributes its configured
 * weight times the remaining clarity gap, so a recorded weight version can always reproduce the
 * score even after the defaults change.
 */
export const scoreClarity = (scoring: InterviewScoring, clarity: Clarity): number =>
  roundScore(
    INTERVIEW_DIMENSIONS.reduce(
      (sum, dimension) => sum + scoring.weights[dimension] * (1 - clarity[dimension]),
      0,
    ),
  );

/** Largest weighted gap wins; ties follow the fixed dimension order for deterministic questions. */
export const nextAmbiguousDimension = (
  scoring: InterviewScoring,
  clarity: Clarity,
): InterviewDimension => {
  let selected: InterviewDimension = 'intent';
  let selectedGap = -1;
  for (const dimension of INTERVIEW_DIMENSIONS) {
    const gap = scoring.weights[dimension] * (1 - clarity[dimension]);
    if (gap > selectedGap) {
      selected = dimension;
      selectedGap = gap;
    }
  }
  return selected;
};
