import type { PerformanceAggregate, PerformanceStats } from './types.js';
import { PERFORMANCE_MAX_SAMPLE_SIZE, PERFORMANCE_MIN_SAMPLE_SIZE } from './types.js';
import { PerformanceError } from './errors.js';

const validateSamples = (samples: readonly number[]): readonly number[] => {
  if (
    samples.length < PERFORMANCE_MIN_SAMPLE_SIZE ||
    samples.length > PERFORMANCE_MAX_SAMPLE_SIZE
  ) {
    throw new PerformanceError(
      'invalid-input',
      `performance measurement needs ${String(PERFORMANCE_MIN_SAMPLE_SIZE)}-${String(
        PERFORMANCE_MAX_SAMPLE_SIZE,
      )} samples`,
    );
  }
  for (const value of samples) {
    if (!Number.isFinite(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER) {
      throw new PerformanceError(
        'invalid-input',
        'performance samples must be finite positive numbers within the safe integer range',
      );
    }
  }
  return [...samples].sort((left, right) => left - right);
};

const percentile = (sorted: readonly number[], fraction: number): number => {
  // Nearest-rank percentile: for small sample sizes p95 is intentionally the maximum.
  const rank = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  const value = sorted[rank];
  if (value === undefined) {
    throw new PerformanceError('invalid-input', 'performance percentile is undefined');
  }
  return value;
};

/**
 * Statistics are computed from the same sorted samples used for aggregation. Noise is the
 * relative range over the median, so a scale-free 5% limit means the same thing in ms or MiB.
 */
export const calculatePerformanceStats = (samples: readonly number[]): PerformanceStats => {
  const sorted = validateSamples(samples);
  const min = sorted[0];
  const max = sorted.at(-1);
  if (min === undefined || max === undefined) {
    throw new PerformanceError('invalid-input', 'performance measurement is empty');
  }
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? (sorted[middle] ?? min)
      : ((sorted[middle - 1] ?? min) + (sorted[middle] ?? min)) / 2;
  const p95 = percentile(sorted, 0.95);
  const noiseRatio = (max - min) / median;
  if (!Number.isFinite(noiseRatio) || noiseRatio < 0) {
    throw new PerformanceError('invalid-input', 'performance noise could not be computed');
  }
  return {
    count: sorted.length,
    min,
    median,
    p95,
    max,
    noiseRatio,
  };
};

export const aggregatePerformanceValue = (
  stats: PerformanceStats,
  aggregate: PerformanceAggregate,
): number => stats[aggregate];

export const samePerformanceStats = (left: PerformanceStats, right: PerformanceStats): boolean =>
  left.count === right.count &&
  left.min === right.min &&
  left.median === right.median &&
  left.p95 === right.p95 &&
  left.max === right.max &&
  left.noiseRatio === right.noiseRatio;
