import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  gitObjectIdSchema,
  nonNegativeIntSchema,
  opaqueIdSchema,
  positiveIntSchema,
  redactedArgvSchema,
  runIdSchema,
  taskIdSchema,
  workingDirectorySchema,
  type Evidence,
} from '../domain/index.js';

export const VALIDATOR_KINDS = ['command'] as const;
export const validatorKindSchema = z.enum(VALIDATOR_KINDS);
export type ValidatorKind = z.infer<typeof validatorKindSchema>;

/** Command validators always execute argv directly; no shell string is accepted. */
export const validatorSpecSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  validatorId: opaqueIdSchema,
  kind: validatorKindSchema,
  argv: redactedArgvSchema,
  cwd: workingDirectorySchema,
  timeoutMs: positiveIntSchema.max(24 * 60 * 60 * 1000),
  /**
   * Exit codes the caller tolerates. Only a zero exit can produce passing evidence because goal
   * completion rejects a pass record with a non-zero code; other tolerated codes remain failures.
   */
  expectedExitCodes: z.array(z.int().min(0).max(255)).min(1).max(16).optional(),
});
export type ValidatorSpec = z.infer<typeof validatorSpecSchema>;

export const runContextSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  runId: runIdSchema,
  projectRoot: absolutePathSchema,
  worktreePath: absolutePathSchema,
  planRevision: nonNegativeIntSchema,
  repoBase: gitObjectIdSchema,
  taskId: taskIdSchema.optional(),
  /** Present when the validator runs on a specific integrated commit. */
  resultCommit: gitObjectIdSchema.optional(),
});
export type RunContext = z.infer<typeof runContextSchema>;

export interface ValidatorPort {
  /**
   * `expectedDiffSha` binds the evidence to the exact workspace snapshot being validated. It is
   * optional because not every caller has a diff; adapters that receive it must record it.
   */
  evaluate(
    spec: ValidatorSpec,
    context: RunContext,
    signal: AbortSignal,
    expectedDiffSha?: string,
  ): Promise<Evidence>;
}
