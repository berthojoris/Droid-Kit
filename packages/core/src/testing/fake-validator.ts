import {
  evidenceSchema,
  type Artifact,
  type Evidence,
  type EvidenceStatus,
  type TestResults,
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
import { settle } from './settle.js';

export interface FakeValidatorOutcome {
  readonly status?: EvidenceStatus;
  readonly exitCode?: number;
  readonly artifacts?: readonly Artifact[];
  readonly testResults?: TestResults;
  readonly notes?: string;
}

export interface FakeValidatorOptions {
  readonly clock?: ClockPort;
  readonly outcome?: FakeValidatorOutcome;
  readonly newEvidenceId?: () => string;
}

const issueCodes = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(',');

/** Deterministic validator used by port and workflow tests; never executes a command. */
export class FakeValidator implements ValidatorPort {
  private readonly clock: ClockPort;
  private readonly outcome: FakeValidatorOutcome;
  private readonly nextId: () => string;
  private counter = 0;

  readonly calls: { readonly spec: ValidatorSpec; readonly context: RunContext }[] = [];

  constructor(options: FakeValidatorOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.outcome = options.outcome ?? {};
    this.nextId =
      options.newEvidenceId ?? (() => `ev-${String((this.counter += 1)).padStart(4, '0')}`);
  }

  evaluate(spec: ValidatorSpec, context: RunContext, signal: AbortSignal): Promise<Evidence> {
    return settle(() => {
      if (signal.aborted) throw new PortError('aborted', 'validator was cancelled');
      const parsedSpec = validatorSpecSchema.safeParse(spec);
      if (!parsedSpec.success) {
        throw new PortError(
          'invalid-input',
          `validator spec is invalid (${issueCodes(parsedSpec.error.issues)})`,
        );
      }
      const parsedContext = runContextSchema.safeParse(context);
      if (!parsedContext.success) {
        throw new PortError(
          'invalid-input',
          `run context is invalid (${issueCodes(parsedContext.error.issues)})`,
        );
      }
      const at = this.clock.now().toISOString();
      const exitCode = this.outcome.exitCode ?? parsedSpec.data.expectedExitCodes?.[0] ?? 0;
      const status = this.outcome.status ?? (exitCode === 0 ? 'pass' : 'fail');
      const evidence = evidenceSchema.parse({
        schemaVersion: 1,
        evidenceId: this.nextId(),
        runId: parsedContext.data.runId,
        planRevision: parsedContext.data.planRevision,
        repoBase: parsedContext.data.repoBase,
        argv: parsedSpec.data.argv,
        cwd: parsedSpec.data.cwd,
        startedAt: at,
        endedAt: at,
        exitCode,
        status,
        artifacts: this.outcome.artifacts ?? [],
        ...(parsedContext.data.taskId === undefined ? {} : { taskId: parsedContext.data.taskId }),
        ...(parsedContext.data.resultCommit === undefined
          ? {}
          : { resultCommit: parsedContext.data.resultCommit }),
        ...(this.outcome.testResults === undefined
          ? {}
          : { testResults: this.outcome.testResults }),
        ...(this.outcome.notes === undefined ? {} : { notes: this.outcome.notes }),
      });
      this.calls.push({ spec: parsedSpec.data, context: parsedContext.data });
      return evidence;
    });
  }
}
