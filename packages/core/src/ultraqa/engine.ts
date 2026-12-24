import {
  compareOpaqueIds,
  evidenceSchema,
  type Evidence,
  type EvidenceStatus,
} from '../domain/index.js';
import { isPortError, type RunContext } from '../ports/index.js';

import { UltraQaError } from './errors.js';
import {
  ULTRAQA_DEFAULT_MAX_CYCLES,
  ULTRAQA_FLAGS,
  ULTRAQA_SCENARIOS,
  ultraQaRepairResultSchema,
  ultraQaRequestSchema,
  ultraQaResultSchema,
  type UltraQaCleanupStatus,
  type UltraQaFailure,
  type UltraQaFailureOrigin,
  type UltraQaOptions,
  type UltraQaReason,
  type UltraQaRepairOutcome,
  type UltraQaRequest,
  type UltraQaResult,
  type UltraQaScenarioCoverage,
  type UltraQaStatus,
  type UltraQaValidator,
} from './types.js';

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

const issueCodes = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(',');

const invalid = (message: string): never => {
  throw new UltraQaError('invalid-input', message);
};

const parseRequest = (raw: unknown): UltraQaRequest => {
  const parsed = ultraQaRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return invalid(`ultraQA request is invalid (${issueCodes(parsed.error.issues)})`);
  }
  return parsed.data;
};

const coverageFor = (
  validators: readonly UltraQaValidator[],
  enforced: boolean,
): UltraQaScenarioCoverage => {
  const covered = new Set(validators.map((validator) => validator.scenario));
  return {
    enforced,
    covered: ULTRAQA_SCENARIOS.filter((scenario) => covered.has(scenario)),
    missing: ULTRAQA_SCENARIOS.filter((scenario) => !covered.has(scenario)),
  };
};

const sameArgv = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const failure = (
  entry: UltraQaValidator,
  cycle: number,
  status: EvidenceStatus,
  origin: UltraQaFailureOrigin,
  evidence?: Evidence,
): UltraQaFailure => ({
  validatorId: entry.spec.validatorId,
  flag: entry.flag,
  scenario: entry.scenario,
  cycle,
  status,
  origin,
  ...(evidence === undefined ? {} : { evidenceId: evidence.evidenceId }),
  ...(evidence?.exitCode === undefined ? {} : { exitCode: evidence.exitCode }),
});

interface CycleRun {
  readonly evidence: readonly Evidence[];
  readonly failures: readonly UltraQaFailure[];
  readonly passedValidatorIds: readonly string[];
  readonly aborted: boolean;
}

/**
 * Runs an explicitly supplied validator matrix, repairs only through an injected adapter and
 * re-runs at most five cycles. It never reads stdout/stderr as proof of success, never treats a
 * timeout/unknown result as green, and always invokes cleanup once a valid run has started.
 */
export class UltraQa {
  private readonly options: UltraQaOptions;

  constructor(options: UltraQaOptions) {
    this.options = options;
  }

  async run(
    rawRequest: unknown,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<UltraQaResult> {
    const request = parseRequest(rawRequest);
    const selectedFlags = new Set(request.flags ?? ULTRAQA_FLAGS);
    const selected = request.validators.filter((validator) => selectedFlags.has(validator.flag));
    if (selected.length === 0) {
      return invalid('flags select no validators');
    }

    const maxCycles = request.maxCycles ?? ULTRAQA_DEFAULT_MAX_CYCLES;
    const coverage = coverageFor(selected, request.requireScenarioCoverage === true);
    const evidenceIds = new Set<string>();
    const flaky = new Set<string>();
    const everPassed = new Set<string>();
    const cycles: {
      cycle: number;
      evidence: Evidence[];
      failures: UltraQaFailure[];
      repair: UltraQaRepairOutcome;
    }[] = [];
    let status: UltraQaStatus = 'passed';
    let reason: UltraQaReason = 'all-validators-passed';
    let cleanupStatus: UltraQaCleanupStatus = 'passed';

    try {
      if (isAborted(signal)) {
        status = 'blocked';
        reason = 'aborted';
      } else if (coverage.enforced && coverage.missing.length > 0) {
        status = 'blocked';
        reason = 'scenario-coverage-missing';
      } else {
        for (let cycleNumber = 1; cycleNumber <= maxCycles; cycleNumber += 1) {
          const cycleRun = await this.runCycle(
            selected,
            request.context,
            signal,
            cycleNumber,
            evidenceIds,
          );
          const cycle = {
            cycle: cycleNumber,
            evidence: [...cycleRun.evidence],
            failures: [...cycleRun.failures],
            repair: 'not-attempted' as UltraQaRepairOutcome,
          };
          cycles.push(cycle);

          for (const validatorId of cycleRun.passedValidatorIds) everPassed.add(validatorId);
          for (const failureEntry of cycleRun.failures) {
            if (
              failureEntry.origin === 'evidence' &&
              failureEntry.status === 'fail' &&
              everPassed.has(failureEntry.validatorId)
            ) {
              flaky.add(failureEntry.validatorId);
            }
          }

          if (cycleRun.aborted) {
            status = 'blocked';
            reason = 'aborted';
            break;
          }
          if (cycle.failures.length === 0) {
            status = 'passed';
            reason = 'all-validators-passed';
            break;
          }

          const hardFailure = cycle.failures.some(
            (entry) => entry.origin !== 'evidence' || entry.status !== 'fail',
          );
          if (hardFailure) {
            status = 'blocked';
            reason = cycle.failures.some((entry) => entry.origin === 'invalid-evidence')
              ? 'invalid-evidence'
              : cycle.failures.some((entry) => entry.origin === 'validator-error')
                ? 'validator-error'
                : 'evidence-not-passed';
            break;
          }
          if (cycleNumber === maxCycles) {
            status = 'failed';
            reason = 'max-cycles-exceeded';
            break;
          }
          if (this.options.repair === undefined) {
            status = 'failed';
            reason = 'repair-unavailable';
            break;
          }

          let repairResult: unknown;
          try {
            repairResult = await this.options.repair.repair({
              runId: request.context.runId,
              cycle: cycleNumber,
              failures: cycle.failures,
              evidence: cycle.evidence,
              signal,
            });
          } catch {
            cycle.repair = 'blocked';
            status = 'blocked';
            reason = isAborted(signal) ? 'aborted' : 'repair-failed';
            break;
          }
          const parsedRepair = ultraQaRepairResultSchema.safeParse(repairResult);
          if (!parsedRepair.success) {
            cycle.repair = 'blocked';
            status = 'blocked';
            reason = 'repair-failed';
            break;
          }
          cycle.repair = parsedRepair.data.status;
          if (parsedRepair.data.status === 'blocked') {
            status = 'blocked';
            reason = 'repair-blocked';
            break;
          }
          if (parsedRepair.data.status === 'no-change') {
            status = 'failed';
            reason = 'repair-no-change';
            break;
          }
        }
      }
    } finally {
      try {
        await this.options.cleanup.cleanup({
          runId: request.context.runId,
          aborted: isAborted(signal),
        });
      } catch {
        cleanupStatus = 'failed';
      }
    }

    if (flaky.size > 0 && status === 'passed') {
      status = 'failed';
      reason = 'flaky-validators';
    }
    if (cleanupStatus === 'failed') {
      status = 'blocked';
      reason = 'cleanup-failed';
    }

    const allEvidence = cycles.flatMap((cycle) => cycle.evidence);
    return ultraQaResultSchema.parse({
      schemaVersion: 1,
      runId: request.context.runId,
      status,
      reason,
      cycles,
      evidenceIds: allEvidence.map((entry) => entry.evidenceId),
      failures: cycles.flatMap((cycle) => cycle.failures),
      flakyValidatorIds: [...flaky].sort(compareOpaqueIds),
      coverage,
      cleanup: { status: cleanupStatus },
    });
  }

  private async runCycle(
    validators: readonly UltraQaValidator[],
    context: RunContext,
    signal: AbortSignal,
    cycle: number,
    evidenceIds: Set<string>,
  ): Promise<CycleRun> {
    const evidence: Evidence[] = [];
    const failures: UltraQaFailure[] = [];
    const passedValidatorIds: string[] = [];
    const evidenceOwners = new Map<string, string>();
    let aborted = false;

    for (const validator of validators) {
      if (isAborted(signal)) {
        aborted = true;
        break;
      }
      let raw: unknown;
      try {
        raw = await this.options.validator.evaluate(validator.spec, context, signal);
      } catch (error) {
        if (isAborted(signal) || (isPortError(error) && error.code === 'aborted')) {
          aborted = isAborted(signal);
          if (!aborted) {
            failures.push(failure(validator, cycle, 'blocked', 'validator-error'));
          }
          break;
        }
        failures.push(failure(validator, cycle, 'unknown', 'validator-error'));
        continue;
      }
      if (isAborted(signal)) {
        aborted = true;
        break;
      }

      const parsed = evidenceSchema.safeParse(raw);
      if (!parsed.success) {
        failures.push(failure(validator, cycle, 'unknown', 'invalid-evidence'));
        continue;
      }
      const result = parsed.data;
      const expectedExitCodes = validator.spec.expectedExitCodes ?? [0];
      const coherentPass =
        result.status !== 'pass' ||
        (result.exitCode === 0 &&
          expectedExitCodes.includes(0) &&
          (result.testResults === undefined || result.testResults.failed === 0));
      const bound =
        result.runId === context.runId &&
        result.planRevision === context.planRevision &&
        result.repoBase === context.repoBase &&
        result.taskId === context.taskId &&
        result.resultCommit === context.resultCommit &&
        result.cwd === validator.spec.cwd &&
        sameArgv(result.argv, validator.spec.argv);
      const duplicateOwner = evidenceOwners.get(result.evidenceId);
      if (!bound || !coherentPass || duplicateOwner !== undefined) {
        failures.push(failure(validator, cycle, 'unknown', 'invalid-evidence'));
        if (duplicateOwner !== undefined) {
          const previousIndex = evidence.findIndex(
            (entry) => entry.evidenceId === result.evidenceId,
          );
          if (previousIndex >= 0) evidence.splice(previousIndex, 1);
          const passedIndex = passedValidatorIds.indexOf(duplicateOwner);
          if (passedIndex >= 0) passedValidatorIds.splice(passedIndex, 1);
          const previousValidator = validators.find(
            (entry) => entry.spec.validatorId === duplicateOwner,
          );
          if (
            previousValidator !== undefined &&
            !failures.some((entry) => entry.validatorId === duplicateOwner && entry.cycle === cycle)
          ) {
            failures.push(failure(previousValidator, cycle, 'unknown', 'invalid-evidence'));
          }
        }
        continue;
      }

      evidenceIds.add(result.evidenceId);
      evidenceOwners.set(result.evidenceId, validator.spec.validatorId);
      evidence.push(result);
      if (result.status === 'pass') {
        passedValidatorIds.push(validator.spec.validatorId);
      } else {
        failures.push(failure(validator, cycle, result.status, 'evidence', result));
      }
    }

    if (isAborted(signal)) aborted = true;
    return { evidence, failures, passedValidatorIds, aborted };
  }
}
