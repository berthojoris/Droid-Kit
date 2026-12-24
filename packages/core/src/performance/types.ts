import { z } from 'zod';

import {
  SCHEMA_VERSION,
  artifactSchema,
  opaqueIdSchema,
  positiveIntSchema,
  redactedArgvSchema,
  runIdSchema,
  sha256Schema,
  utcTimestampSchema,
  workingDirectorySchema,
} from '../domain/index.js';
import { runContextSchema } from '../ports/index.js';

export const PERFORMANCE_DIRECTIONS = ['lower-is-better', 'higher-is-better'] as const;
export const performanceDirectionSchema = z.enum(PERFORMANCE_DIRECTIONS);
export type PerformanceDirection = z.infer<typeof performanceDirectionSchema>;

export const PERFORMANCE_AGGREGATES = ['min', 'median', 'p95', 'max'] as const;
export const performanceAggregateSchema = z.enum(PERFORMANCE_AGGREGATES);
export type PerformanceAggregate = z.infer<typeof performanceAggregateSchema>;

export const PERFORMANCE_MIN_SAMPLE_SIZE = 5;
export const PERFORMANCE_MAX_SAMPLE_SIZE = 30;
export const PERFORMANCE_MAX_WARMUP_RUNS = 10;
export const PERFORMANCE_DEFAULT_TIMEOUT_MS = 600_000;
export const PERFORMANCE_MAX_TIMEOUT_MS = 3_600_000;
export const PERFORMANCE_ARTIFACT_TIMEOUT_MS = 30_000;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const text = (max: number) => z.string().min(1).max(max).refine(nonBlank);
const ratioSchema = z.number().min(0).max(1);
const noiseLimitSchema = z.number().min(0).max(Number.MAX_SAFE_INTEGER);
const metricValueSchema = z.number().positive().max(Number.MAX_SAFE_INTEGER);

export const performanceEnvironmentSchema = z.strictObject({
  platform: z.enum(['win32', 'linux', 'darwin']),
  arch: text(64),
  nodeVersion: text(64),
  cpuModel: text(256).optional(),
  concurrency: positiveIntSchema.max(1024).optional(),
});
export type PerformanceEnvironment = z.infer<typeof performanceEnvironmentSchema>;

export const performanceSampleSchema = z.strictObject({
  value: metricValueSchema,
  /** Per-sample environment lets the engine reject host drift inside one measurement run. */
  environment: performanceEnvironmentSchema,
});
export type PerformanceSample = z.infer<typeof performanceSampleSchema>;

export const performanceWorkloadSchema = z.strictObject({
  id: opaqueIdSchema,
  cwd: workingDirectorySchema,
  argv: redactedArgvSchema,
  fixtureSha256: sha256Schema.optional(),
});
export type PerformanceWorkload = z.infer<typeof performanceWorkloadSchema>;

export const performanceMetricSchema = z.strictObject({
  name: text(128),
  unit: text(32),
  direction: performanceDirectionSchema,
  aggregate: performanceAggregateSchema,
  /** Fraction of the baseline that the candidate may lose without failing. */
  maxRegressionRatio: ratioSchema,
  /** Maximum relative range, `(max-min)/median`, accepted for either measurement set. */
  maxNoiseRatio: noiseLimitSchema,
});
export type PerformanceMetric = z.infer<typeof performanceMetricSchema>;

export const performanceSamplingSchema = z.strictObject({
  warmupRuns: z.int().min(0).max(PERFORMANCE_MAX_WARMUP_RUNS),
  sampleSize: z.int().min(PERFORMANCE_MIN_SAMPLE_SIZE).max(PERFORMANCE_MAX_SAMPLE_SIZE),
});
export type PerformanceSampling = z.infer<typeof performanceSamplingSchema>;

export const performanceContractSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  context: runContextSchema,
  workload: performanceWorkloadSchema,
  metric: performanceMetricSchema,
  sampling: performanceSamplingSchema,
  timeoutMs: positiveIntSchema.max(PERFORMANCE_MAX_TIMEOUT_MS).optional(),
});
export type PerformanceContract = z.infer<typeof performanceContractSchema>;

export const performanceStatsSchema = z
  .strictObject({
    count: z.int().min(PERFORMANCE_MIN_SAMPLE_SIZE).max(PERFORMANCE_MAX_SAMPLE_SIZE),
    min: metricValueSchema,
    median: metricValueSchema,
    p95: metricValueSchema,
    max: metricValueSchema,
    noiseRatio: noiseLimitSchema,
  })
  .refine(
    (stats) =>
      stats.min <= stats.median &&
      stats.median <= stats.p95 &&
      stats.p95 <= stats.max &&
      stats.min <= stats.max,
    { error: 'performance statistics must be ordered min <= median <= p95 <= max' },
  );
export type PerformanceStats = z.infer<typeof performanceStatsSchema>;

const baselineShape = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  runId: runIdSchema,
  /** Digest of the project-root/workload/metric/sampling contract used for this baseline. */
  contractSha256: sha256Schema,
  workloadSha256: sha256Schema,
  environment: performanceEnvironmentSchema,
  samples: z
    .array(metricValueSchema)
    .min(PERFORMANCE_MIN_SAMPLE_SIZE)
    .max(PERFORMANCE_MAX_SAMPLE_SIZE),
  /** Stored summary for audit; the engine recomputes it from samples before reuse. */
  stats: performanceStatsSchema,
  measuredAt: utcTimestampSchema,
});

const sampleCountMatches = (value: {
  readonly samples: readonly number[];
  readonly stats: PerformanceStats;
}): boolean => value.samples.length === value.stats.count;

/** Exact record written for a reusable baseline; the artifact is added after the write. */
export const performanceBaselinePayloadSchema = baselineShape.refine(sampleCountMatches, {
  error: 'baseline samples must match stats.count',
  path: ['samples'],
});
export type PerformanceBaselinePayload = z.infer<typeof performanceBaselinePayloadSchema>;

export const performanceBaselineSchema = baselineShape
  .extend({ artifact: artifactSchema })
  .refine(sampleCountMatches, {
    error: 'baseline samples must match stats.count',
    path: ['samples'],
  });
export type PerformanceBaseline = z.infer<typeof performanceBaselineSchema>;

const candidateShape = z.strictObject({
  environment: performanceEnvironmentSchema,
  samples: z
    .array(metricValueSchema)
    .min(PERFORMANCE_MIN_SAMPLE_SIZE)
    .max(PERFORMANCE_MAX_SAMPLE_SIZE),
  stats: performanceStatsSchema,
});
export const performanceCandidateSchema = candidateShape.refine(sampleCountMatches, {
  error: 'candidate samples must match stats.count',
  path: ['samples'],
});
export type PerformanceCandidate = z.infer<typeof performanceCandidateSchema>;

export const performanceComparisonSchema = z.strictObject({
  baselineValue: metricValueSchema,
  candidateValue: metricValueSchema,
  /** Positive means the candidate is worse in the contract's direction. */
  regressionRatio: z.number(),
});
export type PerformanceComparison = z.infer<typeof performanceComparisonSchema>;

export const PERFORMANCE_STATUSES = ['pass', 'fail', 'blocked'] as const;
export const performanceStatusSchema = z.enum(PERFORMANCE_STATUSES);
export type PerformanceStatus = z.infer<typeof performanceStatusSchema>;

const RESULT_REASONS = {
  pass: ['within-regression-budget'],
  fail: ['regression'],
  blocked: [
    'baseline-invalid',
    'environment-mismatch',
    'baseline-noisy',
    'candidate-noisy',
    'probe-failed',
    'invalid-sample',
    'artifact-failed',
    'aborted',
    'deadline-exceeded',
  ],
} as const satisfies Record<PerformanceStatus, readonly string[]>;

export const PERFORMANCE_REASONS = [
  ...RESULT_REASONS.pass,
  ...RESULT_REASONS.fail,
  ...RESULT_REASONS.blocked,
] as const;
export const performanceReasonSchema = z.enum(PERFORMANCE_REASONS);
export type PerformanceReason = z.infer<typeof performanceReasonSchema>;

const BLOCKED_REASONS = RESULT_REASONS.blocked;

const resultShape = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  runId: runIdSchema,
  status: performanceStatusSchema,
  reason: performanceReasonSchema,
  baseline: performanceBaselineSchema,
  candidate: performanceCandidateSchema.optional(),
  comparison: performanceComparisonSchema.optional(),
  startedAt: utcTimestampSchema,
  endedAt: utcTimestampSchema,
  notes: text(2000).optional(),
});

const blockedReasons: ReadonlySet<PerformanceReason> = new Set(BLOCKED_REASONS);

const resultVerdictRefinement = (
  result: z.infer<typeof resultShape>,
  context: z.RefinementCtx,
): void => {
  if (result.status === 'pass' && result.reason !== 'within-regression-budget') {
    context.addIssue({ code: 'custom', path: ['reason'], message: 'a pass needs a pass reason' });
  }
  if (result.status === 'fail' && result.reason !== 'regression') {
    context.addIssue({
      code: 'custom',
      path: ['reason'],
      message: 'a fail needs a regression reason',
    });
  }
  if (result.status === 'blocked' && !blockedReasons.has(result.reason)) {
    context.addIssue({
      code: 'custom',
      path: ['reason'],
      message: 'a blocked result needs a blocked reason',
    });
  }
  if (result.status !== 'blocked' && blockedReasons.has(result.reason)) {
    context.addIssue({
      code: 'custom',
      path: ['reason'],
      message: 'a measured result needs a verdict reason',
    });
  }
  if (
    result.status !== 'blocked' &&
    (result.candidate === undefined || result.comparison === undefined)
  ) {
    context.addIssue({
      code: 'custom',
      path: ['candidate'],
      message: 'a measured result needs a candidate and comparison',
    });
  }
  if (result.comparison !== undefined && result.candidate === undefined) {
    context.addIssue({
      code: 'custom',
      path: ['comparison'],
      message: 'a comparison requires a candidate',
    });
  }
  if (Date.parse(result.endedAt) < Date.parse(result.startedAt)) {
    context.addIssue({
      code: 'custom',
      path: ['endedAt'],
      message: 'endedAt must not precede startedAt',
    });
  }
};

export const performanceResultPayloadSchema = resultShape.superRefine(resultVerdictRefinement);
export type PerformanceResultPayload = z.infer<typeof resultShape>;

export const performanceResultSchema = resultShape
  .extend({ artifact: artifactSchema.optional() })
  .superRefine((result, context) => {
    resultVerdictRefinement(result, context);
    if (result.status === 'pass' && result.artifact === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['artifact'],
        message: 'a pass needs a measured artifact',
      });
    }
  });
export type PerformanceResult = z.infer<typeof performanceResultSchema>;

export interface PerformanceProbeInput {
  readonly contract: PerformanceContract;
  readonly phase: 'warmup' | 'sample';
  /** Zero-based position inside the phase. */
  readonly index: number;
}

export interface PerformanceProbePort {
  /** Must measure exactly one execution with the supplied workload and return `PerformanceSample`. */
  measure(input: PerformanceProbeInput, signal: AbortSignal): Promise<unknown>;
}

export interface PerformanceStorePort {
  /** Optional adapter root; when present it must match the contract project root. */
  readonly projectRoot?: string;
  /** Must write canonical JSON bytes and return the matching artifact. */
  writeBaseline(record: PerformanceBaselinePayload, signal?: AbortSignal): Promise<unknown>;
  writeResult(record: PerformanceResultPayload, signal?: AbortSignal): Promise<unknown>;
}
