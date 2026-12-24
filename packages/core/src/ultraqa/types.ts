import { z } from 'zod';

import {
  SCHEMA_VERSION,
  evidenceIdSchema,
  evidenceSchema,
  evidenceStatusSchema,
  opaqueIdSchema,
  qaMaxCyclesSchema,
  QA_MAX_CYCLES,
  runIdSchema,
  type Evidence,
} from '../domain/index.js';
import { runContextSchema, validatorSpecSchema, type ValidatorPort } from '../ports/index.js';

/** User-facing validator selectors. The CLI maps flags here; it never builds a shell string. */
export const ULTRAQA_FLAGS = [
  'tests',
  'build',
  'lint',
  'typecheck',
  'interactive',
  'custom',
] as const;
export const qaFlagSchema = z.enum(ULTRAQA_FLAGS);
export type QaFlag = z.infer<typeof qaFlagSchema>;

/** The adversarial matrix from the UltraQA workflow; every item is a toy-fixture scenario. */
export const ULTRAQA_SCENARIOS = [
  'normal',
  'malformed-input',
  'unicode-input',
  'interruption',
  'resume-cancel',
  'stale-state',
  'dirty-worktree',
  'hung-command',
  'flaky-test',
  'deceptive-success',
  'injection',
] as const;
export const qaScenarioSchema = z.enum(ULTRAQA_SCENARIOS);
export type QaScenario = z.infer<typeof qaScenarioSchema>;

export const ULTRAQA_MAX_CYCLES = QA_MAX_CYCLES;
export const ULTRAQA_DEFAULT_MAX_CYCLES = ULTRAQA_MAX_CYCLES;

export const ULTRAQA_STATUSES = ['passed', 'failed', 'blocked'] as const;
export const ultraQaStatusSchema = z.enum(ULTRAQA_STATUSES);
export type UltraQaStatus = z.infer<typeof ultraQaStatusSchema>;

export const ULTRAQA_REASONS = [
  'all-validators-passed',
  'repair-unavailable',
  'repair-no-change',
  'repair-blocked',
  'repair-failed',
  'max-cycles-exceeded',
  'flaky-validators',
  'validator-error',
  'invalid-evidence',
  'evidence-not-passed',
  'scenario-coverage-missing',
  'cleanup-failed',
  'aborted',
] as const;
export const ultraQaReasonSchema = z.enum(ULTRAQA_REASONS);
export type UltraQaReason = z.infer<typeof ultraQaReasonSchema>;

export const ULTRAQA_REPAIR_OUTCOMES = [
  'not-attempted',
  'repaired',
  'no-change',
  'blocked',
] as const;
export const ultraQaRepairOutcomeSchema = z.enum(ULTRAQA_REPAIR_OUTCOMES);
export type UltraQaRepairOutcome = z.infer<typeof ultraQaRepairOutcomeSchema>;

export const ULTRAQA_REPAIR_STATUSES = ['repaired', 'no-change', 'blocked'] as const;
export const ultraQaRepairStatusSchema = z.enum(ULTRAQA_REPAIR_STATUSES);
export type UltraQaRepairStatus = z.infer<typeof ultraQaRepairStatusSchema>;

export const ULTRAQA_CLEANUP_STATUSES = ['passed', 'failed'] as const;
export const ultraQaCleanupStatusSchema = z.enum(ULTRAQA_CLEANUP_STATUSES);
export type UltraQaCleanupStatus = z.infer<typeof ultraQaCleanupStatusSchema>;

export const ULTRAQA_FAILURE_ORIGINS = ['evidence', 'validator-error', 'invalid-evidence'] as const;
export const ultraQaFailureOriginSchema = z.enum(ULTRAQA_FAILURE_ORIGINS);
export type UltraQaFailureOrigin = z.infer<typeof ultraQaFailureOriginSchema>;

export const ultraQaValidatorSchema = z.strictObject({
  flag: qaFlagSchema,
  scenario: qaScenarioSchema,
  spec: validatorSpecSchema,
});
export type UltraQaValidator = z.infer<typeof ultraQaValidatorSchema>;

export const ultraQaRequestSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    context: runContextSchema,
    validators: z.array(ultraQaValidatorSchema).min(1).max(64),
    /** Omitted means every supplied validator is selected. */
    flags: z.array(qaFlagSchema).min(1).max(ULTRAQA_FLAGS.length).optional(),
    maxCycles: qaMaxCyclesSchema.optional(),
    /** The adversarial matrix is reported always; enforcement is explicit. */
    requireScenarioCoverage: z.boolean().optional(),
  })
  .refine(
    (request) =>
      new Set(request.validators.map((validator) => validator.spec.validatorId)).size ===
      request.validators.length,
    { error: 'validator ids must be unique', path: ['validators'] },
  )
  .refine(
    (request) =>
      request.flags === undefined || new Set(request.flags).size === request.flags.length,
    { error: 'flags must be unique', path: ['flags'] },
  );
export type UltraQaRequest = z.infer<typeof ultraQaRequestSchema>;

export const ultraQaFailureSchema = z.strictObject({
  validatorId: opaqueIdSchema,
  flag: qaFlagSchema,
  scenario: qaScenarioSchema,
  cycle: qaMaxCyclesSchema,
  status: evidenceStatusSchema,
  origin: ultraQaFailureOriginSchema,
  evidenceId: evidenceIdSchema.optional(),
  exitCode: z.int().optional(),
});
export type UltraQaFailure = z.infer<typeof ultraQaFailureSchema>;

export const ultraQaCycleSchema = z
  .strictObject({
    cycle: qaMaxCyclesSchema,
    evidence: z.array(evidenceSchema).max(64),
    failures: z.array(ultraQaFailureSchema).max(64),
    repair: ultraQaRepairOutcomeSchema,
  })
  .refine(
    (cycle) =>
      new Set(cycle.evidence.map((entry) => entry.evidenceId)).size === cycle.evidence.length,
    { error: 'cycle evidence ids must be unique', path: ['evidence'] },
  );
export type UltraQaCycle = z.infer<typeof ultraQaCycleSchema>;

export const ultraQaScenarioCoverageSchema = z
  .strictObject({
    enforced: z.boolean(),
    covered: z.array(qaScenarioSchema).max(ULTRAQA_SCENARIOS.length),
    missing: z.array(qaScenarioSchema).max(ULTRAQA_SCENARIOS.length),
  })
  .refine(
    (coverage) =>
      new Set(coverage.covered).size === coverage.covered.length &&
      new Set(coverage.missing).size === coverage.missing.length,
    { error: 'scenario coverage entries must be unique' },
  );
export type UltraQaScenarioCoverage = z.infer<typeof ultraQaScenarioCoverageSchema>;

export const ultraQaCleanupSchema = z.strictObject({
  status: ultraQaCleanupStatusSchema,
});
export type UltraQaCleanup = z.infer<typeof ultraQaCleanupSchema>;

export const ultraQaResultSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    runId: runIdSchema,
    status: ultraQaStatusSchema,
    reason: ultraQaReasonSchema,
    cycles: z.array(ultraQaCycleSchema).max(ULTRAQA_MAX_CYCLES),
    evidenceIds: z.array(evidenceIdSchema).max(ULTRAQA_MAX_CYCLES * 64),
    failures: z.array(ultraQaFailureSchema).max(ULTRAQA_MAX_CYCLES * 64),
    flakyValidatorIds: z.array(opaqueIdSchema).max(64),
    coverage: ultraQaScenarioCoverageSchema,
    cleanup: ultraQaCleanupSchema,
  })
  .refine(
    (result) =>
      new Set(result.evidenceIds).size === result.evidenceIds.length &&
      new Set(result.flakyValidatorIds).size === result.flakyValidatorIds.length,
    { error: 'result ids must be unique' },
  )
  .refine(
    (result) =>
      result.status !== 'passed' ||
      (result.cleanup.status === 'passed' &&
        result.flakyValidatorIds.length === 0 &&
        result.cycles.length > 0 &&
        (result.cycles[result.cycles.length - 1]?.failures.length ?? 1) === 0),
    { error: 'a passed result must have a clean final cycle, no flakiness and passing cleanup' },
  );
export type UltraQaResult = z.infer<typeof ultraQaResultSchema>;

export const ultraQaRepairResultSchema = z.strictObject({
  status: ultraQaRepairStatusSchema,
});
export type UltraQaRepairResult = z.infer<typeof ultraQaRepairResultSchema>;

export interface UltraQaRepairInput {
  readonly runId: string;
  readonly cycle: number;
  readonly failures: readonly UltraQaFailure[];
  readonly evidence: readonly Evidence[];
  readonly signal: AbortSignal;
}

/** A repair adapter owns its model/tool loop; this core never grants edits or permissions. */
export interface UltraQaRepairPort {
  repair(input: UltraQaRepairInput): Promise<UltraQaRepairResult>;
}

export interface UltraQaCleanupInput {
  readonly runId: string;
  readonly aborted: boolean;
}

/**
 * Cleanup must remove only temporary hostile-fixture data owned by this run. It is called on
 * every result path, including pass, failure and abort; a rejection blocks a passing result.
 */
export interface UltraQaCleanupPort {
  cleanup(input: UltraQaCleanupInput): Promise<void>;
}

export interface UltraQaOptions {
  readonly validator: ValidatorPort;
  readonly repair?: UltraQaRepairPort;
  readonly cleanup: UltraQaCleanupPort;
}
