import { randomUUID } from 'node:crypto';
import path from 'node:path';

import {
  evidenceSchema,
  sha256Schema,
  type Evidence,
  type EvidenceStatus,
} from '../domain/index.js';
import {
  PortError,
  runContextSchema,
  validatorSpecSchema,
  type ClockPort,
  type RunContext,
  type ValidatorPort,
  type ValidatorSpec,
} from '../ports/index.js';
import { systemClock } from '../state/index.js';

import { isPlatformError } from './errors.js';
import { realPathInside, type PathFs } from './paths.js';
import { runProcess, type ProcessResult } from './process.js';

export interface CommandValidatorOptions {
  readonly clock?: ClockPort;
  readonly pathFs?: PathFs;
  /** Cap for each captured stream; output is discarded after status classification. */
  readonly maxOutputBytes?: number;
  readonly newEvidenceId?: () => string;
}

const COMMAND_OUTPUT_CAP_BYTES = 256 * 1024;

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

const issueCodes = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(',');

const invalidSpec = (message: string): never => {
  throw new PortError('invalid-input', message);
};

const pathFailure = (cause: unknown): never => {
  if (isPlatformError(cause) && cause.code === 'realpath-failed') {
    throw new PortError('io', 'validator working directory is unavailable', cause);
  }
  if (isPlatformError(cause)) {
    throw new PortError('invalid-input', 'validator working directory escapes the checkout', cause);
  }
  throw new PortError('io', 'validator working directory could not be resolved', cause);
};

/**
 * Executes a command validator with an argv vector and `shell: false`. Status is derived only
 * from the actual process exit; only zero can pass, and stdout/stderr text is never trusted.
 * Raw output is never copied into evidence; a timeout, output-cap or spawn failure cannot pass.
 */
export class CommandValidator implements ValidatorPort {
  private readonly clock: ClockPort;
  private readonly pathFs: PathFs | undefined;
  private readonly maxOutputBytes: number;
  private readonly nextEvidenceId: () => string;

  constructor(options: CommandValidatorOptions = {}) {
    const maxOutputBytes = options.maxOutputBytes ?? COMMAND_OUTPUT_CAP_BYTES;
    if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes <= 0) {
      throw new TypeError('maxOutputBytes must be a positive integer');
    }
    this.clock = options.clock ?? systemClock;
    this.pathFs = options.pathFs;
    this.maxOutputBytes = maxOutputBytes;
    this.nextEvidenceId = options.newEvidenceId ?? (() => `ev-${randomUUID()}`);
  }

  async evaluate(
    rawSpec: ValidatorSpec,
    rawContext: RunContext,
    signal: AbortSignal,
    rawDiffSha?: string,
  ): Promise<Evidence> {
    const specResult = validatorSpecSchema.safeParse(rawSpec);
    if (!specResult.success) {
      return invalidSpec(`validator spec is invalid (${issueCodes(specResult.error.issues)})`);
    }
    const contextResult = runContextSchema.safeParse(rawContext);
    if (!contextResult.success) {
      return invalidSpec(`run context is invalid (${issueCodes(contextResult.error.issues)})`);
    }
    const diffResult = rawDiffSha === undefined ? undefined : sha256Schema.safeParse(rawDiffSha);
    if (diffResult !== undefined && !diffResult.success) {
      return invalidSpec('expected diff digest is invalid');
    }
    const spec = specResult.data;
    const context = contextResult.data;
    const diffSha = diffResult?.data;
    if (isAborted(signal)) throw new PortError('aborted', 'validator was cancelled');

    // The schema accepts either separator so a spec authored on another host still resolves to
    // the same checkout-relative directory.
    const candidate = path.resolve(context.worktreePath, ...spec.cwd.split(/[\\/]/));
    const cwd = await realPathInside(context.worktreePath, candidate, this.pathFs).catch(
      pathFailure,
    );

    const startedAt = this.clock.now().toISOString();
    let result: ProcessResult;
    try {
      result = await runProcess({
        command: spec.argv[0] ?? '',
        args: spec.argv.slice(1),
        cwd,
        timeoutMs: spec.timeoutMs,
        signal,
        maxStdoutBytes: this.maxOutputBytes,
        maxStderrBytes: this.maxOutputBytes,
      });
    } catch (cause) {
      if (isAborted(signal)) throw new PortError('aborted', 'validator was cancelled', cause);
      if (isPlatformError(cause) && cause.code === 'invalid-process-options') {
        throw new PortError('invalid-input', 'validator command options are invalid', cause);
      }
      if (isPlatformError(cause) && cause.code === 'process-spawn-failed') {
        return this.evidence(
          spec,
          context,
          'unknown',
          startedAt,
          undefined,
          'command not started',
          undefined,
          diffSha,
        );
      }
      throw new PortError('io', 'validator command could not be executed', cause);
    }
    const endedAt = this.clock.now().toISOString();
    if (isAborted(signal) || result.status === 'aborted') {
      throw new PortError('aborted', 'validator was cancelled');
    }

    let status: EvidenceStatus;
    let notes: string | undefined;
    if (result.status === 'exited' && result.code !== null) {
      const expected = spec.expectedExitCodes ?? [0];
      // Goal completion rejects a passing record with a non-zero exit code, so only a zero
      // exit can be green even when a caller tolerates other codes for classification.
      status = result.code === 0 && expected.includes(0) ? 'pass' : 'fail';
    } else if (result.status === 'timeout') {
      status = 'fail';
      notes = 'command timed out';
    } else if (result.status === 'output-overflow') {
      status = 'fail';
      notes = 'output limit exceeded';
    } else {
      status = 'fail';
      notes = 'command ended without an exit code';
    }
    // A timeout/output-cap termination can carry a host-assigned exit code; only a normal
    // child exit is a command result worth recording.
    const exitCode = result.status === 'exited' ? (result.code ?? undefined) : undefined;
    return this.evidence(spec, context, status, startedAt, exitCode, notes, endedAt, diffSha);
  }

  private evidence(
    spec: ValidatorSpec,
    context: RunContext,
    status: EvidenceStatus,
    startedAt: string,
    exitCode: number | undefined,
    notes?: string,
    endedAt = this.clock.now().toISOString(),
    diffSha?: string,
  ): Evidence {
    return evidenceSchema.parse({
      schemaVersion: 1,
      evidenceId: this.nextEvidenceId(),
      runId: context.runId,
      ...(diffSha === undefined ? {} : { diffSha }),
      ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
      planRevision: context.planRevision,
      repoBase: context.repoBase,
      ...(context.resultCommit === undefined ? {} : { resultCommit: context.resultCommit }),
      argv: spec.argv,
      cwd: spec.cwd,
      startedAt,
      endedAt,
      ...(exitCode === undefined ? {} : { exitCode }),
      status,
      artifacts: [],
      ...(notes === undefined ? {} : { notes }),
    });
  }
}
