import path from 'node:path';

import { artifactSchema, type Artifact, type Sha256 } from '../domain/index.js';
import type { ClockPort } from '../ports/index.js';
import { canonicalJson, systemClock } from '../state/index.js';

import {
  performanceBaselinePayloadSha256,
  performanceContractSha256,
  performanceResultPayloadSha256,
  performanceWorkloadSha256,
} from './digest.js';
import { PerformanceError } from './errors.js';
import {
  aggregatePerformanceValue,
  calculatePerformanceStats,
  samePerformanceStats,
} from './stats.js';
import {
  PERFORMANCE_ARTIFACT_TIMEOUT_MS,
  PERFORMANCE_DEFAULT_TIMEOUT_MS,
  PERFORMANCE_MAX_TIMEOUT_MS,
  performanceBaselinePayloadSchema,
  performanceBaselineSchema,
  performanceCandidateSchema,
  performanceComparisonSchema,
  performanceContractSchema,
  performanceResultPayloadSchema,
  performanceResultSchema,
  performanceSampleSchema,
  type PerformanceBaseline,
  type PerformanceBaselinePayload,
  type PerformanceCandidate,
  type PerformanceComparison,
  type PerformanceContract,
  type PerformanceEnvironment,
  type PerformanceProbePort,
  type PerformanceReason,
  type PerformanceResult,
  type PerformanceResultPayload,
  type PerformanceSample,
  type PerformanceStats,
  type PerformanceStorePort,
} from './types.js';

const issueCodes = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(',');

const invalid = (message: string): never => {
  throw new PerformanceError('invalid-input', message);
};

const parseContract = (raw: unknown): PerformanceContract => {
  const parsed = performanceContractSchema.safeParse(raw);
  if (!parsed.success) {
    return invalid(`performance contract is invalid (${issueCodes(parsed.error.issues)})`);
  }
  return parsed.data;
};

const parseBaseline = (raw: unknown): PerformanceBaseline => {
  const parsed = performanceBaselineSchema.safeParse(raw);
  if (!parsed.success) {
    return invalid(`performance baseline is invalid (${issueCodes(parsed.error.issues)})`);
  }
  return parsed.data;
};

const timestamp = (clock: ClockPort): string => {
  const now = clock.now();
  if (Number.isNaN(now.getTime())) return invalid('clock returned an invalid date');
  return now.toISOString();
};

const sameEnvironment = (left: PerformanceEnvironment, right: PerformanceEnvironment): boolean =>
  canonicalJson(left) === canonicalJson(right);

const baselinePayload = (baseline: PerformanceBaseline): PerformanceBaselinePayload => {
  const payload = { ...baseline };
  Reflect.deleteProperty(payload, 'artifact');
  return payload;
};

const artifactFor = (
  raw: unknown,
  payload: PerformanceBaselinePayload | PerformanceResultPayload,
  expectedSha256: Sha256,
): Artifact | undefined => {
  const parsed = artifactSchema.safeParse(raw);
  if (!parsed.success || parsed.data.sha256 !== expectedSha256) return undefined;
  const sizeBytes = Buffer.byteLength(canonicalJson(payload), 'utf8');
  if (parsed.data.sizeBytes !== undefined && parsed.data.sizeBytes !== sizeBytes) return undefined;
  return parsed.data;
};

const measurementReason = (cause: unknown): PerformanceReason | undefined => {
  if (!(cause instanceof PerformanceError)) return undefined;
  switch (cause.code) {
    case 'aborted':
    case 'deadline-exceeded':
    case 'environment-mismatch':
    case 'invalid-sample':
      return cause.code;
    default:
      return undefined;
  }
};

const runWithDeadline = async <T>(
  work: (signal: AbortSignal) => Promise<T>,
  callerSignal: AbortSignal,
  timeoutMs: number,
): Promise<T> => {
  if (callerSignal.aborted) throw new PerformanceError('aborted', 'performance run was cancelled');
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = (): void => {
    controller.abort();
  };
  callerSignal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const abortError = (): PerformanceError =>
    timedOut
      ? new PerformanceError('deadline-exceeded', 'performance deadline was reached')
      : new PerformanceError('aborted', 'performance run was cancelled');
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => {
            reject(abortError());
          },
          { once: true },
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    callerSignal.removeEventListener('abort', onAbort);
  }
};

interface Measurement {
  readonly samples: readonly number[];
  readonly stats: PerformanceStats;
  readonly environment: PerformanceEnvironment;
}

export interface PerformanceGoalOptions {
  readonly probe: PerformanceProbePort;
  readonly store: PerformanceStorePort;
  readonly clock?: ClockPort;
  /** Bound for one artifact write; the default is deliberately shorter than a measurement run. */
  readonly artifactTimeoutMs?: number;
}

/**
 * Runs repeated measurements through an injected probe, then applies an explicit noise and
 * regression contract. The engine never trusts a predeclared score: a pass must carry a
 * digest-verified artifact written from the measured record.
 */
export class PerformanceGoal {
  private readonly options: PerformanceGoalOptions;
  private readonly clock: ClockPort;
  private readonly artifactTimeoutMs: number;

  constructor(options: PerformanceGoalOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
    this.artifactTimeoutMs = options.artifactTimeoutMs ?? PERFORMANCE_ARTIFACT_TIMEOUT_MS;
    if (
      !Number.isInteger(this.artifactTimeoutMs) ||
      this.artifactTimeoutMs < 1 ||
      this.artifactTimeoutMs > PERFORMANCE_MAX_TIMEOUT_MS
    ) {
      throw new PerformanceError('invalid-input', 'artifact timeout is invalid');
    }
  }

  async captureBaseline(
    rawContract: unknown,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<PerformanceBaseline> {
    const contract = parseContract(rawContract);
    this.assertStoreRoot(contract);
    const timeoutMs = contract.timeoutMs ?? PERFORMANCE_DEFAULT_TIMEOUT_MS;
    const measurement = await runWithDeadline(
      (deadlineSignal) => this.measure(contract, deadlineSignal),
      signal,
      timeoutMs,
    );
    const payload: PerformanceBaselinePayload = {
      schemaVersion: contract.schemaVersion,
      runId: contract.context.runId,
      contractSha256: performanceContractSha256(contract),
      workloadSha256: performanceWorkloadSha256(contract.workload),
      environment: measurement.environment,
      samples: [...measurement.samples],
      stats: measurement.stats,
      measuredAt: timestamp(this.clock),
    };
    const parsedPayload = performanceBaselinePayloadSchema.safeParse(payload);
    if (!parsedPayload.success) return invalid('baseline record is invalid');
    const artifact = await this.writeBaselineArtifact(parsedPayload.data);
    const parsed = performanceBaselineSchema.safeParse({ ...parsedPayload.data, artifact });
    if (!parsed.success) return invalid('baseline record is invalid');
    return parsed.data;
  }

  async evaluate(
    rawContract: unknown,
    rawBaseline: unknown,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<PerformanceResult> {
    const contract = parseContract(rawContract);
    this.assertStoreRoot(contract);
    const baseline = parseBaseline(rawBaseline);
    const startedAt = timestamp(this.clock);
    const baselineStats = this.revalidateBaseline(contract, baseline);
    if (baselineStats === undefined) {
      return await this.blockedResult(contract, baseline, 'baseline-invalid', startedAt);
    }
    if (baselineStats.noiseRatio > contract.metric.maxNoiseRatio) {
      return await this.blockedResult(contract, baseline, 'baseline-noisy', startedAt);
    }

    let measurement: Measurement;
    try {
      measurement = await runWithDeadline(
        (deadlineSignal) => this.measure(contract, deadlineSignal),
        signal,
        contract.timeoutMs ?? PERFORMANCE_DEFAULT_TIMEOUT_MS,
      );
    } catch (cause) {
      return await this.blockedResult(
        contract,
        baseline,
        this.reasonForMeasurementError(cause),
        startedAt,
      );
    }

    const candidate = performanceCandidateSchema.safeParse({
      environment: measurement.environment,
      samples: [...measurement.samples],
      stats: measurement.stats,
    });
    if (!candidate.success) return invalid('candidate measurement is invalid');
    const candidateData = candidate.data;
    if (!sameEnvironment(baseline.environment, candidateData.environment)) {
      return await this.blockedResult(
        contract,
        baseline,
        'environment-mismatch',
        startedAt,
        candidateData,
      );
    }
    if (candidateData.stats.noiseRatio > contract.metric.maxNoiseRatio) {
      return await this.blockedResult(
        contract,
        baseline,
        'candidate-noisy',
        startedAt,
        candidateData,
      );
    }

    const comparison = this.compare(baselineStats, candidateData, contract);
    const withinBudget =
      comparison.regressionRatio <= contract.metric.maxRegressionRatio + Number.EPSILON * 16;
    const status = withinBudget ? 'pass' : 'fail';
    const endedAt = timestamp(this.clock);
    const payload: PerformanceResultPayload = {
      schemaVersion: contract.schemaVersion,
      runId: contract.context.runId,
      status,
      reason: withinBudget ? 'within-regression-budget' : 'regression',
      baseline,
      candidate: candidateData,
      comparison,
      startedAt,
      endedAt,
    };
    const parsedPayload = performanceResultPayloadSchema.safeParse(payload);
    if (!parsedPayload.success) return invalid('performance result is invalid');

    if (!withinBudget) {
      try {
        const artifact = await this.writeResultArtifact(parsedPayload.data);
        return this.parseResult({ ...parsedPayload.data, artifact });
      } catch {
        return this.parseResult(parsedPayload.data);
      }
    }

    try {
      const artifact = await this.writeResultArtifact(parsedPayload.data);
      return this.parseResult({ ...parsedPayload.data, artifact });
    } catch {
      return await this.blockedResult(
        contract,
        baseline,
        'artifact-failed',
        startedAt,
        candidateData,
        comparison,
        'result artifact could not be written and verified',
      );
    }
  }

  private assertStoreRoot(contract: PerformanceContract): void {
    const root = this.options.store.projectRoot;
    if (root === undefined) return;
    if (path.resolve(root) !== path.resolve(contract.context.projectRoot)) {
      return invalid('performance store root does not match the contract project root');
    }
  }

  private async measure(contract: PerformanceContract, signal: AbortSignal): Promise<Measurement> {
    const warmups = await this.collect(contract, 'warmup', contract.sampling.warmupRuns, signal);
    const samples = await this.collect(contract, 'sample', contract.sampling.sampleSize, signal);
    const all = [...warmups, ...samples];
    const environment = all[0]?.environment;
    if (environment === undefined) {
      throw new PerformanceError('invalid-sample', 'performance probe returned no samples');
    }
    for (const sample of all) {
      if (!sameEnvironment(sample.environment, environment)) {
        throw new PerformanceError(
          'environment-mismatch',
          'performance samples were measured in different environments',
        );
      }
    }
    const values = samples.map((sample) => sample.value);
    const stats = calculatePerformanceStats(values);
    return { samples: values, stats, environment };
  }

  private async collect(
    contract: PerformanceContract,
    phase: 'warmup' | 'sample',
    count: number,
    signal: AbortSignal,
  ): Promise<PerformanceSample[]> {
    const samples: PerformanceSample[] = [];
    for (let index = 0; index < count; index += 1) {
      let raw: unknown;
      try {
        raw = await this.options.probe.measure(
          { contract: structuredClone(contract), phase, index },
          signal,
        );
      } catch (cause) {
        if (measurementReason(cause) !== undefined) {
          throw cause;
        }
        throw new PerformanceError(
          'probe-failed',
          `performance probe failed during ${phase} sample ${String(index)}`,
          cause,
        );
      }
      const parsed = performanceSampleSchema.safeParse(raw);
      if (!parsed.success) {
        throw new PerformanceError(
          'invalid-sample',
          `performance probe returned an invalid ${phase} sample at ${String(index)}`,
        );
      }
      samples.push(parsed.data);
    }
    return samples;
  }

  private revalidateBaseline(
    contract: PerformanceContract,
    baseline: PerformanceBaseline,
  ): PerformanceStats | undefined {
    if (baseline.contractSha256 !== performanceContractSha256(contract)) return undefined;
    if (baseline.workloadSha256 !== performanceWorkloadSha256(contract.workload)) return undefined;
    const payload = baselinePayload(baseline);
    const artifact = artifactFor(
      baseline.artifact,
      payload,
      performanceBaselinePayloadSha256(payload),
    );
    if (artifact === undefined) return undefined;
    if (baseline.samples.length !== contract.sampling.sampleSize) return undefined;
    let stats: PerformanceStats;
    try {
      stats = calculatePerformanceStats(baseline.samples);
    } catch {
      return undefined;
    }
    if (!samePerformanceStats(stats, baseline.stats)) return undefined;
    return stats;
  }

  private compare(
    baselineStats: PerformanceStats,
    candidate: PerformanceCandidate,
    contract: PerformanceContract,
  ): PerformanceComparison {
    const baselineValue = aggregatePerformanceValue(baselineStats, contract.metric.aggregate);
    const candidateValue = aggregatePerformanceValue(candidate.stats, contract.metric.aggregate);
    const lowerIsBetter = contract.metric.direction === 'lower-is-better';
    const relativeChange = (candidateValue - baselineValue) / baselineValue;
    const regressionRatio = lowerIsBetter ? relativeChange : -relativeChange;
    const parsed = performanceComparisonSchema.safeParse({
      baselineValue,
      candidateValue,
      regressionRatio,
    });
    if (!parsed.success) return invalid('performance comparison is invalid');
    return parsed.data;
  }

  private async blockedResult(
    contract: PerformanceContract,
    baseline: PerformanceBaseline,
    reason: PerformanceReason,
    startedAt: string,
    candidate?: PerformanceCandidate,
    comparison?: PerformanceComparison,
    notes?: string,
  ): Promise<PerformanceResult> {
    const endedAt = timestamp(this.clock);
    const payload: PerformanceResultPayload = {
      schemaVersion: contract.schemaVersion,
      runId: contract.context.runId,
      status: 'blocked',
      reason,
      baseline,
      ...(candidate === undefined ? {} : { candidate }),
      ...(comparison === undefined ? {} : { comparison }),
      startedAt,
      endedAt,
      ...(notes === undefined ? {} : { notes }),
    };
    const parsed = performanceResultPayloadSchema.safeParse(payload);
    if (!parsed.success) return invalid('performance result is invalid');
    // An artifact-failed verdict means the store just failed; do not retry it. Other blocked
    // verdicts are durable evidence too, but a failed evidence write must not change the verdict.
    if (reason !== 'artifact-failed') {
      try {
        const artifact = await this.writeResultArtifact(parsed.data);
        return this.parseResult({ ...parsed.data, artifact });
      } catch {
        // Fall through to the artifact-free blocked result.
      }
    }
    return this.parseResult(parsed.data);
  }

  private parseResult(value: unknown): PerformanceResult {
    const parsed = performanceResultSchema.safeParse(value);
    if (!parsed.success) return invalid('performance result is invalid');
    return parsed.data;
  }

  private reasonForMeasurementError(cause: unknown): PerformanceReason {
    return measurementReason(cause) ?? 'probe-failed';
  }

  private async writeBaselineArtifact(payload: PerformanceBaselinePayload): Promise<Artifact> {
    let raw: unknown;
    try {
      raw = await runWithDeadline(
        (signal) => this.options.store.writeBaseline(structuredClone(payload), signal),
        new AbortController().signal,
        this.artifactTimeoutMs,
      );
    } catch (cause) {
      throw new PerformanceError(
        'artifact-failed',
        'baseline artifact could not be written',
        cause,
      );
    }
    const artifact = artifactFor(raw, payload, performanceBaselinePayloadSha256(payload));
    if (artifact === undefined) {
      throw new PerformanceError(
        'artifact-failed',
        'baseline artifact does not match the measured record',
      );
    }
    return artifact;
  }

  private async writeResultArtifact(payload: PerformanceResultPayload): Promise<Artifact> {
    let raw: unknown;
    try {
      raw = await runWithDeadline(
        (signal) => this.options.store.writeResult(structuredClone(payload), signal),
        new AbortController().signal,
        this.artifactTimeoutMs,
      );
    } catch (cause) {
      throw new PerformanceError('artifact-failed', 'result artifact could not be written', cause);
    }
    const artifact = artifactFor(raw, payload, performanceResultPayloadSha256(payload));
    if (artifact === undefined) {
      throw new PerformanceError(
        'artifact-failed',
        'result artifact does not match the measured record',
      );
    }
    return artifact;
  }
}
