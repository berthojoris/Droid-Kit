import { evidenceSchema, type Evidence } from '../domain/index.js';
import {
  isPortError,
  sameSlopSnapshot,
  slopPassResultSchema,
  slopPlanSchema,
  slopSnapshotSchema,
  type ClockPort,
  type RunContext,
  type SlopApplyInput,
  type SlopOptions,
  type SlopPlanItem,
  type SlopSnapshot,
  type ValidatorSpec,
} from '../ports/index.js';
import { systemClock } from '../state/index.js';

import { SlopError } from './errors.js';
import {
  SLOP_DEFAULT_MAX_PASSES,
  slopRequestSchema,
  slopResultSchema,
  type SlopPass,
  type SlopPassStatus,
  type SlopReason,
  type SlopRequest,
  type SlopResult,
  type SlopStatus,
} from './types.js';

const DEFAULT_SLOP_TIMEOUT_MS = 600_000;
const MAX_SLOP_TIMEOUT_MS = 3_600_000;
const ROLLBACK_TIMEOUT_MS = 30_000;

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

const issueCodes = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(',');

const invalid = (message: string): never => {
  throw new SlopError('invalid-input', message);
};

const parseRequest = (raw: unknown): SlopRequest => {
  const parsed = slopRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return invalid(`cleanup request is invalid (${issueCodes(parsed.error.issues)})`);
  }
  return parsed.data;
};

const timestamp = (clock: ClockPort): string => {
  const now = clock.now();
  if (Number.isNaN(now.getTime())) return invalid('clock returned an invalid date');
  return now.toISOString();
};

const sameArgv = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const withTimeout = <T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new SlopError('deadline-exceeded', message));
    }, timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (cause: unknown) => {
        clearTimeout(timer);
        reject(cause instanceof Error ? cause : new Error('cleanup operation failed'));
      },
    );
  });

const runWithDeadline = async <T>(
  work: (signal: AbortSignal) => Promise<T>,
  callerSignal: AbortSignal,
  timeoutMs: number,
): Promise<T> => {
  if (isAborted(callerSignal)) throw new SlopError('aborted', 'cleanup was cancelled');
  const controller = new AbortController();
  const onAbort = (): void => {
    controller.abort();
  };
  callerSignal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    return await withTimeout(work(controller.signal), timeoutMs, 'cleanup deadline was reached');
  } finally {
    clearTimeout(timer);
    callerSignal.removeEventListener('abort', onAbort);
  }
};

const failedPass = (
  pass: number,
  item: SlopPlanItem,
  status: SlopPassStatus,
  changedFiles: readonly string[] = [],
  evidenceIds: readonly string[] = [],
): SlopPass => ({
  pass,
  item,
  status,
  changedFiles: [...changedFiles],
  evidenceIds: [...evidenceIds],
});

interface CheckResult {
  readonly evidenceIds: readonly string[];
  readonly passed: boolean;
  readonly aborted: boolean;
  readonly error: boolean;
}

interface RollbackOutcome {
  readonly attempted: boolean;
  readonly restored: boolean;
  readonly evidenceIds: readonly string[];
  readonly final: SlopSnapshot | undefined;
}

interface ResultInput {
  readonly request: SlopRequest;
  readonly baseline: SlopSnapshot;
  readonly plan: readonly SlopPlanItem[];
  readonly passes: readonly SlopPass[];
  readonly final: SlopSnapshot | undefined;
  readonly status: SlopStatus;
  readonly reason: SlopReason;
  readonly baselineEvidenceIds: readonly string[];
  readonly verificationEvidenceIds: readonly string[];
  readonly rollbackEvidenceIds: readonly string[];
  readonly rollback: { readonly attempted: boolean; readonly restored: boolean };
  readonly startedAt: string;
}

/**
 * Applies a bounded, scoped anti-slop cleanup through an injected executor. The engine itself
 * never edits source. It locks the baseline with validators, rejects out-of-scope changes,
 * reruns validators after every pass and restores the baseline when a pass regresses.
 */
export class SlopCleanup {
  private readonly options: SlopOptions;
  private readonly clock: ClockPort;

  constructor(options: SlopOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
  }

  async run(
    rawRequest: unknown,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<SlopResult> {
    const parsed = parseRequest(rawRequest);
    const request: SlopRequest = {
      ...parsed,
      context: structuredClone(parsed.context),
      scope: [...parsed.scope],
      validators: structuredClone(parsed.validators),
    };
    if (isAborted(signal)) throw new SlopError('aborted', 'cleanup was cancelled');
    const startedAt = timestamp(this.clock);
    return runWithDeadline(
      (laneSignal) => this.execute(request, laneSignal, startedAt),
      signal,
      this.timeout(),
    );
  }

  private async execute(
    request: SlopRequest,
    signal: AbortSignal,
    startedAt: string,
  ): Promise<SlopResult> {
    const baseline = await this.options.workspace
      .snapshot(signal)
      .then((raw) => this.parseSnapshot(raw))
      .catch((cause: unknown) => {
        if (isAborted(signal) || (isPortError(cause) && cause.code === 'aborted')) {
          throw new SlopError('aborted', 'cleanup was cancelled', cause);
        }
        throw new SlopError('workspace-unavailable', 'cleanup workspace could not be read', cause);
      });
    if (!baseline.files.every((path) => request.scope.includes(path))) {
      return invalid('cleanup scope does not cover the baseline changed files');
    }
    if (baseline.base !== request.context.repoBase) {
      return invalid('baseline snapshot does not match the run repo base');
    }

    const baselineCheck = await this.check(
      request.validators,
      request.context,
      signal,
      baseline.diffSha256,
      new Set(),
    );
    if (baselineCheck.aborted) throw new SlopError('aborted', 'cleanup was cancelled');
    if (!baselineCheck.passed) {
      return this.result({
        request,
        baseline,
        plan: [],
        passes: [],
        final: baseline,
        status: 'blocked',
        reason: baselineCheck.error ? 'validator-error' : 'baseline-failed',
        baselineEvidenceIds: baselineCheck.evidenceIds,
        verificationEvidenceIds: [],
        rollbackEvidenceIds: [],
        rollback: { attempted: false, restored: false },
        startedAt,
      });
    }

    if (baseline.filesChanged === 0) {
      return this.noChange(request, baseline, baselineCheck.evidenceIds, startedAt);
    }

    let plannerRaw: unknown;
    try {
      plannerRaw = await this.options.planner.plan({
        context: structuredClone(request.context),
        source: structuredClone(baseline),
        scope: [...request.scope],
        signal,
      });
    } catch (cause) {
      if (isAborted(signal) || (isPortError(cause) && cause.code === 'aborted')) {
        throw new SlopError('aborted', 'cleanup was cancelled', cause);
      }
      return this.blocked(
        request,
        baseline,
        [],
        baselineCheck.evidenceIds,
        'plan-invalid',
        startedAt,
      );
    }
    const planParsed = slopPlanSchema.safeParse(plannerRaw);
    if (!planParsed.success) {
      return this.blocked(
        request,
        baseline,
        [],
        baselineCheck.evidenceIds,
        'plan-invalid',
        startedAt,
      );
    }
    const plan = planParsed.data.items;
    const maxPasses = request.maxPasses ?? SLOP_DEFAULT_MAX_PASSES;
    if (plan.length > maxPasses || plan.some((item) => !request.scope.includes(item.path))) {
      return this.blocked(
        request,
        baseline,
        [],
        baselineCheck.evidenceIds,
        'plan-invalid',
        startedAt,
      );
    }
    if (plan.length === 0) {
      return this.noChange(request, baseline, baselineCheck.evidenceIds, startedAt);
    }

    const passes: SlopPass[] = [];
    const verificationEvidenceIds: string[] = [];
    const rollbackNow = (): Promise<RollbackOutcome> =>
      this.rollback(
        request,
        baseline,
        true,
        new Set([
          ...baselineCheck.evidenceIds,
          ...verificationEvidenceIds,
          ...passes.flatMap((entry) => entry.evidenceIds),
        ]),
      );
    let current = baseline;
    for (const [index, item] of plan.entries()) {
      if (isAborted(signal)) {
        return this.abortResult(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          passes,
          verificationEvidenceIds,
          startedAt,
        );
      }
      const passNumber = index + 1;
      let applyRaw: unknown;
      try {
        const input: SlopApplyInput = {
          context: structuredClone(request.context),
          item: structuredClone(item),
          pass: passNumber,
          source: structuredClone(current),
          signal,
        };
        applyRaw = await this.options.executor.apply(input);
      } catch (cause) {
        const aborted = isAborted(signal) || (isPortError(cause) && cause.code === 'aborted');
        const rolled = await rollbackNow();
        const failed = failedPass(passNumber, item, 'apply-failed');
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [...passes, failed],
          verificationEvidenceIds,
          rolled,
          startedAt,
          aborted,
          aborted ? undefined : 'apply-failed',
        );
      }

      const applied = slopPassResultSchema.safeParse(applyRaw);
      if (!applied.success) {
        const rolled = await rollbackNow();
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [...passes, failedPass(passNumber, item, 'apply-failed')],
          verificationEvidenceIds,
          rolled,
          startedAt,
          false,
          'apply-failed',
        );
      }
      const priorEvidence = new Set([
        ...baselineCheck.evidenceIds,
        ...verificationEvidenceIds,
        ...passes.flatMap((entry) => entry.evidenceIds),
      ]);
      if (applied.data.evidenceIds.some((id) => priorEvidence.has(id))) {
        const rolled = await rollbackNow();
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [...passes, failedPass(passNumber, item, 'apply-failed', applied.data.changedFiles)],
          verificationEvidenceIds,
          rolled,
          startedAt,
          false,
          'apply-failed',
        );
      }
      if (isAborted(signal)) {
        const rolled = await rollbackNow();
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [
            ...passes,
            failedPass(
              passNumber,
              item,
              'regressed',
              applied.data.changedFiles,
              applied.data.evidenceIds,
            ),
          ],
          verificationEvidenceIds,
          rolled,
          startedAt,
          true,
        );
      }
      const outOfScope = applied.data.changedFiles.some((path) => !request.scope.includes(path));
      if (applied.data.changedFiles.length === 0 || outOfScope) {
        const rolled = await rollbackNow();
        const reason: SlopReason = rolled.restored
          ? outOfScope
            ? 'out-of-scope'
            : 'stalled'
          : 'rollback-failed';
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [
            ...passes,
            failedPass(
              passNumber,
              item,
              outOfScope ? 'out-of-scope' : 'apply-failed',
              applied.data.changedFiles,
              applied.data.evidenceIds,
            ),
          ],
          verificationEvidenceIds,
          rolled,
          startedAt,
          false,
          reason,
        );
      }

      const beforePass = current;
      try {
        current = this.parseSnapshot(await this.options.workspace.snapshot(signal));
      } catch (cause) {
        const aborted = isAborted(signal) || (isPortError(cause) && cause.code === 'aborted');
        const workspaceFailure =
          cause instanceof SlopError && cause.code === 'workspace-unavailable';
        const rolled = await rollbackNow();
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [
            ...passes,
            failedPass(
              passNumber,
              item,
              aborted ? 'regressed' : 'apply-failed',
              applied.data.changedFiles,
              applied.data.evidenceIds,
            ),
          ],
          verificationEvidenceIds,
          rolled,
          startedAt,
          aborted,
          aborted ? undefined : workspaceFailure ? 'workspace-unavailable' : 'apply-failed',
        );
      }
      if (current.base !== baseline.base) {
        const rolled = await rollbackNow();
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [
            ...passes,
            failedPass(
              passNumber,
              item,
              'apply-failed',
              applied.data.changedFiles,
              applied.data.evidenceIds,
            ),
          ],
          verificationEvidenceIds,
          rolled,
          startedAt,
          false,
          rolled.restored ? 'workspace-unavailable' : 'rollback-failed',
        );
      }
      if (!current.files.every((path) => request.scope.includes(path))) {
        const rolled = await rollbackNow();
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [
            ...passes,
            failedPass(
              passNumber,
              item,
              'out-of-scope',
              applied.data.changedFiles,
              applied.data.evidenceIds,
            ),
          ],
          verificationEvidenceIds,
          rolled,
          startedAt,
          false,
          rolled.restored ? 'out-of-scope' : 'rollback-failed',
        );
      }
      if (sameSlopSnapshot(current, beforePass)) {
        const rolled = await rollbackNow();
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [
            ...passes,
            failedPass(
              passNumber,
              item,
              'apply-failed',
              applied.data.changedFiles,
              applied.data.evidenceIds,
            ),
          ],
          verificationEvidenceIds,
          rolled,
          startedAt,
          false,
          rolled.restored ? 'stalled' : 'rollback-failed',
        );
      }

      const reserved = new Set([
        ...baselineCheck.evidenceIds,
        ...verificationEvidenceIds,
        ...passes.flatMap((entry) => entry.evidenceIds),
        ...applied.data.evidenceIds,
      ]);
      const check = await this.check(
        request.validators,
        request.context,
        signal,
        current.diffSha256,
        reserved,
      );
      verificationEvidenceIds.push(...check.evidenceIds);
      if (check.aborted) {
        const rolled = await rollbackNow();
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [
            ...passes,
            failedPass(
              passNumber,
              item,
              'regressed',
              applied.data.changedFiles,
              applied.data.evidenceIds,
            ),
          ],
          verificationEvidenceIds,
          rolled,
          startedAt,
          true,
        );
      }
      if (!check.passed) {
        const rolled = await rollbackNow();
        return this.rollbackOutcome(
          request,
          baseline,
          plan,
          baselineCheck.evidenceIds,
          [
            ...passes,
            failedPass(
              passNumber,
              item,
              'regressed',
              applied.data.changedFiles,
              applied.data.evidenceIds,
            ),
          ],
          verificationEvidenceIds,
          rolled,
          startedAt,
          false,
          check.error ? 'validator-error' : undefined,
        );
      }
      passes.push({
        pass: passNumber,
        item: structuredClone(item),
        status: 'verified',
        changedFiles: [...applied.data.changedFiles],
        evidenceIds: [...applied.data.evidenceIds],
      });
    }

    if (sameSlopSnapshot(current, baseline)) {
      return this.result({
        request,
        baseline,
        plan,
        passes,
        final: current,
        status: 'blocked',
        reason: 'stalled',
        baselineEvidenceIds: baselineCheck.evidenceIds,
        verificationEvidenceIds,
        rollbackEvidenceIds: [],
        rollback: { attempted: false, restored: false },
        startedAt,
      });
    }
    return this.result({
      request,
      baseline,
      plan,
      passes,
      final: current,
      status: 'cleaned',
      reason: 'all-passes-verified',
      baselineEvidenceIds: baselineCheck.evidenceIds,
      verificationEvidenceIds,
      rollbackEvidenceIds: [],
      rollback: { attempted: false, restored: false },
      startedAt,
    });
  }

  private parseSnapshot(raw: unknown): SlopSnapshot {
    const parsed = slopSnapshotSchema.safeParse(raw);
    if (!parsed.success) {
      throw new SlopError('workspace-unavailable', 'cleanup workspace snapshot is invalid');
    }
    return parsed.data;
  }

  private async check(
    specs: readonly ValidatorSpec[],
    context: RunContext,
    signal: AbortSignal,
    expectedDiffSha: string,
    reserved: ReadonlySet<string>,
  ): Promise<CheckResult> {
    const evidenceIds: string[] = [];
    const seen = new Set<string>();
    for (const spec of specs) {
      if (isAborted(signal)) {
        return { evidenceIds, passed: false, aborted: true, error: false };
      }
      let raw: unknown;
      try {
        raw = await this.options.validator.evaluate(
          structuredClone(spec),
          structuredClone(context),
          signal,
          expectedDiffSha,
        );
      } catch (cause) {
        if (isAborted(signal) || (isPortError(cause) && cause.code === 'aborted')) {
          return { evidenceIds, passed: false, aborted: true, error: false };
        }
        return { evidenceIds, passed: false, aborted: false, error: true };
      }
      const parsed = evidenceSchema.safeParse(raw);
      if (!parsed.success) {
        return { evidenceIds, passed: false, aborted: false, error: true };
      }
      const evidence = parsed.data;
      if (seen.has(evidence.evidenceId) || reserved.has(evidence.evidenceId)) {
        return { evidenceIds, passed: false, aborted: false, error: true };
      }
      seen.add(evidence.evidenceId);
      evidenceIds.push(evidence.evidenceId);
      if (!this.passingEvidence(evidence, spec, context, expectedDiffSha)) {
        return { evidenceIds, passed: false, aborted: false, error: false };
      }
    }
    return { evidenceIds, passed: true, aborted: false, error: false };
  }

  private passingEvidence(
    evidence: Evidence,
    spec: ValidatorSpec,
    context: RunContext,
    expectedDiffSha: string,
  ): boolean {
    return (
      evidence.status === 'pass' &&
      evidence.exitCode === 0 &&
      (evidence.testResults === undefined ||
        (evidence.testResults.failed === 0 && evidence.testResults.passed > 0)) &&
      evidence.diffSha === expectedDiffSha &&
      evidence.runId === context.runId &&
      evidence.planRevision === context.planRevision &&
      evidence.repoBase === context.repoBase &&
      evidence.taskId === context.taskId &&
      evidence.resultCommit === context.resultCommit &&
      evidence.cwd === spec.cwd &&
      sameArgv(evidence.argv, spec.argv)
    );
  }

  private async rollback(
    request: SlopRequest,
    baseline: SlopSnapshot,
    forced: boolean,
    reserved: ReadonlySet<string>,
  ): Promise<RollbackOutcome> {
    if (!forced) {
      return { attempted: false, restored: false, evidenceIds: [], final: baseline };
    }
    const rollbackSignal = new AbortController().signal;
    let observed: SlopSnapshot | undefined;
    try {
      await withTimeout(
        this.options.workspace.rollback(rollbackSignal),
        ROLLBACK_TIMEOUT_MS,
        'cleanup rollback timed out',
      );
      observed = await this.trySnapshot(rollbackSignal);
      if (observed === undefined || !sameSlopSnapshot(observed, baseline)) {
        return { attempted: true, restored: false, evidenceIds: [], final: observed };
      }
      const check = await withTimeout(
        this.check(
          request.validators,
          request.context,
          rollbackSignal,
          baseline.diffSha256,
          reserved,
        ),
        ROLLBACK_TIMEOUT_MS,
        'cleanup rollback validation timed out',
      );
      return {
        attempted: true,
        restored: check.passed,
        evidenceIds: check.evidenceIds,
        final: observed,
      };
    } catch {
      const final = observed ?? (await this.trySnapshot(rollbackSignal));
      return { attempted: true, restored: false, evidenceIds: [], final };
    }
  }

  private async trySnapshot(signal: AbortSignal): Promise<SlopSnapshot | undefined> {
    try {
      return this.parseSnapshot(
        await withTimeout(
          this.options.workspace.snapshot(signal),
          ROLLBACK_TIMEOUT_MS,
          'cleanup snapshot timed out',
        ),
      );
    } catch {
      return undefined;
    }
  }

  private rollbackOutcome(
    request: SlopRequest,
    baseline: SlopSnapshot,
    plan: readonly SlopPlanItem[],
    baselineEvidenceIds: readonly string[],
    passes: readonly SlopPass[],
    verificationEvidenceIds: readonly string[],
    rolled: RollbackOutcome,
    startedAt: string,
    aborted: boolean,
    forcedReason?: SlopReason,
  ): Promise<SlopResult> {
    const status: SlopStatus = rolled.restored ? 'rolled-back' : 'blocked';
    const reason: SlopReason = aborted
      ? rolled.restored
        ? 'aborted'
        : 'rollback-failed'
      : (forcedReason ??
        (rolled.restored
          ? passes.length === 0
            ? 'apply-failed'
            : 'regression'
          : 'rollback-failed'));
    return Promise.resolve(
      this.result({
        request,
        baseline,
        plan,
        passes,
        final: rolled.final,
        status,
        reason,
        baselineEvidenceIds,
        verificationEvidenceIds,
        rollbackEvidenceIds: rolled.evidenceIds,
        rollback: { attempted: rolled.attempted, restored: rolled.restored },
        startedAt,
      }),
    );
  }

  private abortResult(
    request: SlopRequest,
    baseline: SlopSnapshot,
    plan: readonly SlopPlanItem[],
    baselineEvidenceIds: readonly string[],
    passes: readonly SlopPass[],
    verificationEvidenceIds: readonly string[],
    startedAt: string,
  ): Promise<SlopResult> {
    return this.rollback(
      request,
      baseline,
      passes.length > 0,
      new Set([
        ...baselineEvidenceIds,
        ...verificationEvidenceIds,
        ...passes.flatMap((entry) => entry.evidenceIds),
      ]),
    ).then((rolled) =>
      this.result({
        request,
        baseline,
        plan,
        passes,
        final: rolled.final,
        status: 'blocked',
        reason: rolled.attempted && !rolled.restored ? 'rollback-failed' : 'aborted',
        baselineEvidenceIds,
        verificationEvidenceIds,
        rollbackEvidenceIds: rolled.evidenceIds,
        rollback: { attempted: rolled.attempted, restored: rolled.restored },
        startedAt,
      }),
    );
  }

  private noChange(
    request: SlopRequest,
    baseline: SlopSnapshot,
    baselineEvidenceIds: readonly string[],
    startedAt: string,
  ): Promise<SlopResult> {
    return Promise.resolve(
      this.result({
        request,
        baseline,
        plan: [],
        passes: [],
        final: baseline,
        status: 'no-change',
        reason: 'plan-empty',
        baselineEvidenceIds,
        verificationEvidenceIds: [],
        rollbackEvidenceIds: [],
        rollback: { attempted: false, restored: false },
        startedAt,
      }),
    );
  }

  private blocked(
    request: SlopRequest,
    baseline: SlopSnapshot,
    plan: readonly SlopPlanItem[],
    baselineEvidenceIds: readonly string[],
    reason: SlopReason,
    startedAt: string,
  ): Promise<SlopResult> {
    return Promise.resolve(
      this.result({
        request,
        baseline,
        plan,
        passes: [],
        final: baseline,
        status: 'blocked',
        reason,
        baselineEvidenceIds,
        verificationEvidenceIds: [],
        rollbackEvidenceIds: [],
        rollback: { attempted: false, restored: false },
        startedAt,
      }),
    );
  }

  private timeout(): number {
    const value = this.options.timeoutMs ?? DEFAULT_SLOP_TIMEOUT_MS;
    if (!Number.isInteger(value) || value < 100 || value > MAX_SLOP_TIMEOUT_MS) {
      throw new SlopError('invalid-input', 'cleanup timeout is invalid');
    }
    return value;
  }

  private result(input: ResultInput): SlopResult {
    const evidenceIds = [
      ...input.baselineEvidenceIds,
      ...input.verificationEvidenceIds,
      ...input.rollbackEvidenceIds,
      ...input.passes.flatMap((pass) => pass.evidenceIds),
    ];
    try {
      return slopResultSchema.parse({
        schemaVersion: 1,
        runId: input.request.context.runId,
        status: input.status,
        reason: input.reason,
        baseline: input.baseline,
        plan: { items: [...input.plan] },
        passes: [...input.passes],
        ...(input.final === undefined ? {} : { final: input.final }),
        baselineEvidenceIds: [...input.baselineEvidenceIds],
        verificationEvidenceIds: [...input.verificationEvidenceIds],
        rollbackEvidenceIds: [...input.rollbackEvidenceIds],
        evidenceIds: [...new Set(evidenceIds)],
        rollback: input.rollback,
        startedAt: input.startedAt,
        endedAt: timestamp(this.clock),
      });
    } catch (cause) {
      throw new SlopError('invalid-input', 'cleanup result is invalid', cause);
    }
  }
}
