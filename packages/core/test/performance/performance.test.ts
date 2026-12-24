import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ManualClock } from '../../src/testing/index.js';
import {
  NodePerformanceStore,
  PerformanceError,
  PerformanceGoal,
  calculatePerformanceStats,
  canonicalJson,
  performanceBaselinePayloadSha256,
  performanceBaselineSchema,
  performanceContractSha256,
  performanceResultPayloadSha256,
  performanceWorkloadSha256,
  performanceResultSchema,
  type Artifact,
  type PerformanceBaseline,
  type PerformanceBaselinePayload,
  type PerformanceEnvironment,
  type PerformanceProbeInput,
  type PerformanceProbePort,
  type PerformanceResult,
  type PerformanceResultPayload,
  type PerformanceStorePort,
  type RunContext,
} from '../../src/index.js';

const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const BASE = 'a'.repeat(40);
const AT = '2024-05-01T10:00:00.000Z';
const CONTEXT: RunContext = {
  schemaVersion: 1,
  runId: RUN_ID,
  projectRoot: 'C:\\repo',
  worktreePath: 'C:\\repo',
  planRevision: 1,
  repoBase: BASE,
};
const ENVIRONMENT: PerformanceEnvironment = {
  platform: 'linux',
  arch: 'x64',
  nodeVersion: 'v24.19.0',
  cpuModel: 'Test CPU',
  concurrency: 1,
};
const OTHER_ENVIRONMENT: PerformanceEnvironment = {
  ...ENVIRONMENT,
  arch: 'arm64',
};

const STABLE = [999, 100, 101, 102, 103, 104] as const;
const STABLE_CANDIDATE = [999, 100, 101, 102, 103, 104] as const;
const REGRESSED_CANDIDATE = [999, 120, 121, 122, 123, 124] as const;
const IMPROVED_CANDIDATE = [999, 106, 107, 108, 109, 110] as const;

interface ContractOptions {
  readonly context?: RunContext;
  readonly argv?: readonly string[];
  readonly direction?: 'lower-is-better' | 'higher-is-better';
  readonly aggregate?: 'min' | 'median' | 'p95' | 'max';
  readonly maxRegressionRatio?: number;
  readonly maxNoiseRatio?: number;
  readonly sampleSize?: number;
  readonly warmupRuns?: number;
  readonly timeoutMs?: number;
}

const makeContract = (options: ContractOptions = {}) => ({
  schemaVersion: 1 as const,
  context: options.context ?? CONTEXT,
  workload: {
    id: 'bench-startup',
    cwd: '.' as const,
    argv: [...(options.argv ?? ['node', 'bench.mjs'])],
  },
  metric: {
    name: 'startup latency',
    unit: 'ms',
    direction: options.direction ?? ('lower-is-better' as const),
    aggregate: options.aggregate ?? ('median' as const),
    maxRegressionRatio: options.maxRegressionRatio ?? 0.05,
    maxNoiseRatio: options.maxNoiseRatio ?? 0.05,
  },
  sampling: {
    warmupRuns: options.warmupRuns ?? 1,
    sampleSize: options.sampleSize ?? 5,
  },
  ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
});

interface ProbeOptions {
  readonly environmentAt?: (call: number) => PerformanceEnvironment;
  readonly hangAt?: number;
  readonly errorAt?: number;
  readonly mutateContract?: boolean;
}

class ScriptedProbe implements PerformanceProbePort {
  readonly calls: PerformanceProbeInput[] = [];
  private index = 0;

  constructor(
    private readonly values: readonly number[],
    private readonly options: ProbeOptions = {},
  ) {}

  measure(input: PerformanceProbeInput, signal: AbortSignal): Promise<unknown> {
    const call = this.calls.length;
    this.calls.push(input);
    if (this.options.hangAt !== undefined && call >= this.options.hangAt) {
      return new Promise<never>(() => undefined);
    }
    if (this.options.errorAt === call) {
      return Promise.reject(new Error('probe crashed'));
    }
    if (signal.aborted) {
      return Promise.reject(new PerformanceError('aborted', 'cancelled'));
    }
    if (this.options.mutateContract === true) {
      input.contract.workload.argv.push('mutated-by-probe');
    }
    const value = this.values[this.index];
    this.index += 1;
    if (value === undefined) return Promise.reject(new Error('scripted probe exhausted'));
    return Promise.resolve({
      value,
      environment: this.options.environmentAt?.(call) ?? ENVIRONMENT,
    });
  }
}

class FakeStore implements PerformanceStorePort {
  readonly baselineRecords: PerformanceBaselinePayload[] = [];
  readonly resultRecords: PerformanceResultPayload[] = [];
  baselineError: Error | undefined;
  resultError: Error | undefined;
  hangBaseline = false;
  hangResult = false;
  tamperBaselineSha = false;
  tamperResultSha = false;
  lastBaselineSignal: AbortSignal | undefined;
  lastResultSignal: AbortSignal | undefined;
  private readonly artifactRoot = path.join(process.cwd(), '.omd-performance-test', RUN_ID);

  writeBaseline(record: PerformanceBaselinePayload, signal?: AbortSignal): Promise<Artifact> {
    this.lastBaselineSignal = signal;
    this.baselineRecords.push(record);
    if (this.hangBaseline) return new Promise<Artifact>(() => undefined);
    if (this.baselineError !== undefined) return Promise.reject(this.baselineError);
    return Promise.resolve(
      this.artifact(
        'baseline.json',
        record,
        performanceBaselinePayloadSha256(record),
        this.tamperBaselineSha,
      ),
    );
  }

  writeResult(record: PerformanceResultPayload, signal?: AbortSignal): Promise<Artifact> {
    this.lastResultSignal = signal;
    this.resultRecords.push(record);
    if (this.hangResult) return new Promise<Artifact>(() => undefined);
    if (this.resultError !== undefined) return Promise.reject(this.resultError);
    return Promise.resolve(
      this.artifact(
        'result.json',
        record,
        performanceResultPayloadSha256(record),
        this.tamperResultSha,
      ),
    );
  }

  private artifact(
    name: string,
    record: PerformanceBaselinePayload | PerformanceResultPayload,
    sha256: string,
    tamperSha: boolean,
  ): Artifact {
    return {
      path: path.join(this.artifactRoot, name),
      sha256: tamperSha ? '0'.repeat(64) : sha256,
      sizeBytes: Buffer.byteLength(canonicalJson(record), 'utf8'),
    };
  }
}

const clock = (): ManualClock => new ManualClock(AT);

const makeGoal = (probe: ScriptedProbe, store: FakeStore, manualClock = clock()): PerformanceGoal =>
  new PerformanceGoal({ probe, store, clock: manualClock });

const capture = async (
  probe: ScriptedProbe,
  store: FakeStore,
  options: ContractOptions = {},
  manualClock = clock(),
): Promise<{
  goal: PerformanceGoal;
  contract: ReturnType<typeof makeContract>;
  baseline: PerformanceBaseline;
}> => {
  const goal = makeGoal(probe, store, manualClock);
  const contract = makeContract(options);
  const baseline = await goal.captureBaseline(contract);
  return { goal, contract, baseline };
};

const withoutBaselineArtifact = (baseline: PerformanceBaseline): PerformanceBaselinePayload => ({
  schemaVersion: baseline.schemaVersion,
  runId: baseline.runId,
  contractSha256: baseline.contractSha256,
  workloadSha256: baseline.workloadSha256,
  environment: baseline.environment,
  samples: baseline.samples,
  stats: baseline.stats,
  measuredAt: baseline.measuredAt,
});

const withoutResultArtifact = (result: PerformanceResult): PerformanceResultPayload => ({
  schemaVersion: result.schemaVersion,
  runId: result.runId,
  status: result.status,
  reason: result.reason,
  baseline: result.baseline,
  ...(result.candidate === undefined ? {} : { candidate: result.candidate }),
  ...(result.comparison === undefined ? {} : { comparison: result.comparison }),
  startedAt: result.startedAt,
  endedAt: result.endedAt,
  ...(result.notes === undefined ? {} : { notes: result.notes }),
});

describe('performance statistics', () => {
  it('computes ordered stats and nearest-rank p95 deterministically', () => {
    expect(calculatePerformanceStats([100, 101, 102, 103, 200])).toEqual({
      count: 5,
      min: 100,
      median: 102,
      p95: 200,
      max: 200,
      noiseRatio: 100 / 102,
    });

    const twenty = Array.from({ length: 20 }, (_value, index) => index + 1);
    expect(calculatePerformanceStats(twenty)).toMatchObject({
      count: 20,
      min: 1,
      median: 10.5,
      p95: 19,
      max: 20,
    });
  });

  it('rejects a short or non-positive sample set', () => {
    expect(() => calculatePerformanceStats([1, 2, 3, 4])).toThrow(PerformanceError);
    expect(() => calculatePerformanceStats([1, 2, 3, 4, 0])).toThrow(PerformanceError);
  });
});

describe('PerformanceGoal baseline capture', () => {
  it('runs warmups and samples, then writes a digest-verified baseline artifact', async () => {
    const probe = new ScriptedProbe(STABLE);
    const store = new FakeStore();
    const goal = makeGoal(probe, store);
    const contract = makeContract();
    const baseline = await goal.captureBaseline(contract);

    expect(probe.calls.map((call) => call.phase)).toEqual([
      'warmup',
      'sample',
      'sample',
      'sample',
      'sample',
      'sample',
    ]);
    expect(baseline.samples).toEqual([100, 101, 102, 103, 104]);
    expect(baseline.stats).toMatchObject({ count: 5, median: 102, noiseRatio: 4 / 102 });
    expect(baseline.contractSha256).toBe(performanceContractSha256(contract));
    expect(store.baselineRecords).toHaveLength(1);
    expect(baseline.artifact.sha256).toBe(
      performanceBaselinePayloadSha256(withoutBaselineArtifact(baseline)),
    );
    expect(performanceBaselineSchema.safeParse(baseline).success).toBe(true);
  });

  it('does not let a probe mutate the contract used for the measurement digest', async () => {
    const probe = new ScriptedProbe(STABLE, { mutateContract: true });
    const store = new FakeStore();
    const goal = makeGoal(probe, store);
    const contract = makeContract();
    const baseline = await goal.captureBaseline(contract);

    expect(contract.workload.argv).toEqual(['node', 'bench.mjs']);
    expect(baseline.contractSha256).toBe(performanceContractSha256(contract));
    expect(baseline.workloadSha256).toBe(performanceWorkloadSha256(contract.workload));
  });

  it('bounds an artifact write that never settles', async () => {
    const probe = new ScriptedProbe(STABLE);
    const store = new FakeStore();
    store.hangBaseline = true;
    const goal = new PerformanceGoal({
      probe,
      store,
      clock: clock(),
      artifactTimeoutMs: 20,
    });

    await expect(goal.captureBaseline(makeContract())).rejects.toMatchObject({
      code: 'artifact-failed',
    });
    expect(store.lastBaselineSignal?.aborted).toBe(true);
  });

  it('rejects a malformed contract before calling the probe', async () => {
    const probe = new ScriptedProbe(STABLE);
    const store = new FakeStore();
    const goal = makeGoal(probe, store);

    await expect(goal.captureBaseline({})).rejects.toMatchObject({ code: 'invalid-input' });
    expect(probe.calls).toHaveLength(0);
    expect(store.baselineRecords).toHaveLength(0);
  });

  it('surfaces an artifact write failure instead of returning a baseline', async () => {
    const probe = new ScriptedProbe(STABLE);
    const store = new FakeStore();
    store.baselineError = new Error('disk full');
    const goal = makeGoal(probe, store);

    await expect(goal.captureBaseline(makeContract())).rejects.toMatchObject({
      code: 'artifact-failed',
    });
  });
});

describe('PerformanceGoal verdicts', () => {
  it('passes a within-budget candidate only with a verified measured artifact', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('pass');
    expect(result.reason).toBe('within-regression-budget');
    expect(result.comparison).toMatchObject({
      baselineValue: 102,
      candidateValue: 102,
      regressionRatio: 0,
    });
    expect(result.artifact?.sha256).toBe(
      performanceResultPayloadSha256(withoutResultArtifact(result)),
    );
    expect(store.resultRecords).toHaveLength(1);
    expect(performanceResultSchema.safeParse(result).success).toBe(true);
    expect(performanceResultSchema.safeParse({ ...result, artifact: undefined }).success).toBe(
      false,
    );
  });

  it('fails a regression beyond the contract without pretending it is a blocker', async () => {
    const probe = new ScriptedProbe([...STABLE, ...REGRESSED_CANDIDATE]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('fail');
    expect(result.reason).toBe('regression');
    expect(result.comparison?.regressionRatio).toBeCloseTo(20 / 102);
    expect(result.artifact).toBeDefined();
    expect(store.resultRecords).toHaveLength(1);
  });

  it('supports higher-is-better metrics with the same regression contract', async () => {
    const probe = new ScriptedProbe([...STABLE, ...IMPROVED_CANDIDATE]);
    const store = new FakeStore();
    const goal = makeGoal(probe, store);
    const contract = makeContract({ direction: 'higher-is-better' });
    const baseline = await goal.captureBaseline(contract);
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('pass');
    expect(result.comparison?.regressionRatio).toBeLessThan(0);
  });

  it('blocks a noisy baseline before measuring a candidate', async () => {
    const probe = new ScriptedProbe([999, 100, 100, 100, 100, 200]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const callsAfterBaseline = probe.calls.length;
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('baseline-noisy');
    expect(result.candidate).toBeUndefined();
    expect(result.artifact).toBeDefined();
    expect(store.resultRecords).toHaveLength(1);
    expect(probe.calls).toHaveLength(callsAfterBaseline);
  });

  it('keeps a blocked verdict when the evidence write also fails', async () => {
    const probe = new ScriptedProbe([999, 100, 100, 100, 100, 200]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    store.resultError = new Error('evidence unavailable');
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('baseline-noisy');
    expect(result.artifact).toBeUndefined();
    expect(store.resultRecords).toHaveLength(1);
  });

  it('blocks a noisy candidate even when its aggregate is inside the regression budget', async () => {
    const probe = new ScriptedProbe([...STABLE, 999, 100, 100, 100, 100, 200]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('candidate-noisy');
    expect(result.candidate?.stats.noiseRatio).toBeGreaterThan(0.05);
    expect(result.comparison).toBeUndefined();
  });

  it('blocks a candidate measured in a different environment', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE], {
      environmentAt: (call) => (call >= 6 ? OTHER_ENVIRONMENT : ENVIRONMENT),
    });
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('environment-mismatch');
    expect(result.candidate).toBeDefined();
  });

  it('blocks a probe failure', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE], { errorAt: 6 });
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('probe-failed');
    expect(result.candidate).toBeUndefined();
  });

  it('blocks a non-positive or invalid sample', async () => {
    const probe = new ScriptedProbe([...STABLE, 999, 0, 101, 102, 103, 104]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('invalid-sample');
  });

  it('turns a result artifact failure into a blocked result, not a pass', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    store.resultError = new Error('artifact unavailable');
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('artifact-failed');
    expect(result.candidate).toBeDefined();
    expect(result.comparison?.regressionRatio).toBe(0);
    expect(result.artifact).toBeUndefined();
    expect(store.resultRecords).toHaveLength(1);
  });

  it('blocks a result artifact with the wrong digest', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    store.tamperResultSha = true;
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('artifact-failed');
  });
});

describe('PerformanceGoal baseline integrity', () => {
  it('blocks a baseline whose contract digest was changed', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const callsAfterBaseline = probe.calls.length;
    const result = await goal.evaluate(contract, {
      ...baseline,
      contractSha256: 'b'.repeat(64),
    });

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('baseline-invalid');
    expect(probe.calls).toHaveLength(callsAfterBaseline);
  });

  it('blocks a baseline whose artifact digest was changed', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const result = await goal.evaluate(contract, {
      ...baseline,
      artifact: { ...baseline.artifact, sha256: 'c'.repeat(64) },
    });

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('baseline-invalid');
  });

  it('blocks a baseline whose artifact size does not match its record', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const result = await goal.evaluate(contract, {
      ...baseline,
      artifact: { ...baseline.artifact, sizeBytes: 1 },
    });

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('baseline-invalid');
  });

  it('blocks a baseline measured for a different workload', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new FakeStore();
    const { goal, baseline } = await capture(probe, store);
    const result = await goal.evaluate(
      makeContract({ argv: ['node', 'different-benchmark.mjs'] }),
      baseline,
    );

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('baseline-invalid');
  });

  it('blocks a baseline with altered sample statistics', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const result = await goal.evaluate(contract, {
      ...baseline,
      stats: { ...baseline.stats, noiseRatio: 0.01 },
    });

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('baseline-invalid');
  });

  it('rejects a malformed baseline before measuring a candidate', async () => {
    const probe = new ScriptedProbe([...STABLE]);
    const store = new FakeStore();
    const goal = makeGoal(probe, store);

    await expect(goal.evaluate(makeContract(), {})).rejects.toMatchObject({
      code: 'invalid-input',
    });
    expect(probe.calls).toHaveLength(0);
  });
});

describe('PerformanceGoal bounds', () => {
  it('blocks when the overall measurement deadline is reached', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE], { hangAt: 6 });
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store, { timeoutMs: 50 });
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('deadline-exceeded');
  });

  it('blocks a pre-aborted candidate without calling the probe', async () => {
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new FakeStore();
    const { goal, contract, baseline } = await capture(probe, store);
    const callsAfterBaseline = probe.calls.length;
    const controller = new AbortController();
    controller.abort();
    const result = await goal.evaluate(contract, baseline, controller.signal);

    expect(result.status).toBe('blocked');
    expect(result.reason).toBe('aborted');
    expect(probe.calls).toHaveLength(callsAfterBaseline);
  });
});

describe('NodePerformanceStore', () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it('writes canonical baseline and result artifacts that the engine can verify', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omd performance '));
    roots.push(root);
    const context = { ...CONTEXT, projectRoot: root, worktreePath: root };
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE]);
    const store = new NodePerformanceStore(root);
    const goal = new PerformanceGoal({ probe, store, clock: clock() });
    const contract = makeContract({ context });
    const baseline = await goal.captureBaseline(contract);
    const result = await goal.evaluate(contract, baseline);

    expect(result.status).toBe('pass');
    const baselinePath = baseline.artifact.path;
    const resultPath = result.artifact?.path;
    if (resultPath === undefined) throw new Error('missing result artifact');
    expect(path.dirname(baselinePath)).toBe(path.join(root, '.omd', 'performance', RUN_ID));
    expect(path.basename(baselinePath)).toMatch(/^baseline-[a-f0-9]{64}\.json$/);
    expect(path.dirname(resultPath)).toBe(path.join(root, '.omd', 'performance', RUN_ID));
    expect(path.basename(resultPath)).toMatch(/^result-[a-f0-9]{64}\.json$/);
    const baselineText = await readFile(baselinePath, 'utf8');
    expect(baselineText).toBe(canonicalJson(withoutBaselineArtifact(baseline)));
    expect(baseline.artifact.sha256).toBe(
      performanceBaselinePayloadSha256(withoutBaselineArtifact(baseline)),
    );
    expect(baseline.artifact.sizeBytes).toBe(Buffer.byteLength(baselineText, 'utf8'));
    const resultRecord = await readFile(resultPath, 'utf8');
    expect(resultRecord).toBe(canonicalJson(withoutResultArtifact(result)));
    expect(result.artifact?.sha256).toBe(
      performanceResultPayloadSha256(withoutResultArtifact(result)),
    );
  });

  it('keeps repeated evaluations in one run instead of overwriting history', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omd performance history '));
    roots.push(root);
    const context = { ...CONTEXT, projectRoot: root, worktreePath: root };
    const probe = new ScriptedProbe([...STABLE, ...STABLE_CANDIDATE, ...REGRESSED_CANDIDATE]);
    const store = new NodePerformanceStore(root);
    const goal = new PerformanceGoal({ probe, store, clock: clock() });
    const contract = makeContract({ context });
    const baseline = await goal.captureBaseline(contract);
    const first = await goal.evaluate(contract, baseline);
    const second = await goal.evaluate(contract, baseline);

    expect(first.status).toBe('pass');
    expect(second.status).toBe('fail');
    expect(first.artifact?.path).not.toBe(second.artifact?.path);
    const firstText = await readFile(first.artifact?.path ?? '', 'utf8');
    const secondText = await readFile(second.artifact?.path ?? '', 'utf8');
    expect(firstText).toBe(canonicalJson(withoutResultArtifact(first)));
    expect(secondText).toBe(canonicalJson(withoutResultArtifact(second)));
  });

  it('tolerates concurrent directory creation for the same run', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omd performance concurrent '));
    roots.push(root);
    const fake = new FakeStore();
    const probe = new ScriptedProbe(STABLE);
    const goal = makeGoal(probe, fake);
    await goal.captureBaseline(makeContract());
    const payload = fake.baselineRecords[0];
    if (payload === undefined) throw new Error('missing baseline payload');
    const store = new NodePerformanceStore(root);

    const other = { ...payload, measuredAt: '2024-05-01T10:01:00.000Z' };
    const artifacts = await Promise.all([store.writeBaseline(payload), store.writeBaseline(other)]);
    expect(artifacts[0].path).not.toBe(artifacts[1].path);
    expect(artifacts[0].sha256).not.toBe(artifacts[1].sha256);
    const retry = await store.writeBaseline(payload);
    expect(retry.path).toBe(artifacts[0].path);
    expect(retry.sha256).toBe(artifacts[0].sha256);
  });

  it('honors a pre-aborted artifact write signal', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omd performance abort '));
    roots.push(root);
    const fake = new FakeStore();
    const probe = new ScriptedProbe(STABLE);
    const goal = makeGoal(probe, fake);
    await goal.captureBaseline(makeContract());
    const payload = fake.baselineRecords[0];
    if (payload === undefined) throw new Error('missing baseline payload');
    const store = new NodePerformanceStore(root);
    const controller = new AbortController();
    controller.abort();

    await expect(store.writeBaseline(payload, controller.signal)).rejects.toBeDefined();
  });

  it('rejects a store whose root disagrees with the contract project root', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omd performance root '));
    const other = await mkdtemp(path.join(tmpdir(), 'omd performance other '));
    roots.push(root, other);
    const context = { ...CONTEXT, projectRoot: root, worktreePath: root };
    const probe = new ScriptedProbe(STABLE);
    const store = new NodePerformanceStore(other);
    const goal = new PerformanceGoal({ probe, store, clock: clock() });

    await expect(goal.captureBaseline(makeContract({ context }))).rejects.toMatchObject({
      code: 'invalid-input',
    });
    expect(probe.calls).toHaveLength(0);
  });

  it('refuses to write below a project root that is not a real directory', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omd performance file '));
    roots.push(root);
    const file = path.join(root, 'not-a-directory');
    await writeFile(file, 'x');
    const fake = new FakeStore();
    const probe = new ScriptedProbe(STABLE);
    const goal = makeGoal(probe, fake);
    await goal.captureBaseline(makeContract());
    const payload = fake.baselineRecords[0];
    expect(payload).toBeDefined();
    if (payload === undefined) throw new Error('missing baseline payload');
    const store = new NodePerformanceStore(file);

    await expect(store.writeBaseline(payload)).rejects.toMatchObject({
      code: 'artifact-failed',
    });
  });
});
