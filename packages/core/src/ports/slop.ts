import { z } from 'zod';

import {
  evidenceIdSchema,
  gitObjectIdSchema,
  repoRelativePathSchema,
  sha256Schema,
} from '../domain/index.js';
import type { ClockPort } from './clock.js';
import { validatorSpecSchema, type RunContext, type ValidatorPort } from './validator.js';

export const SLOP_SMELLS = [
  'fallback',
  'duplication',
  'dead-code',
  'needless-abstraction',
  'boundary',
  'missing-test',
  'comments',
  'other',
] as const;
export const slopSmellSchema = z.enum(SLOP_SMELLS);
export type SlopSmell = z.infer<typeof slopSmellSchema>;

export const SLOP_ACTIONS = [
  'remove',
  'simplify',
  'deduplicate',
  'replace',
  'rename',
  'add-test',
] as const;
export const slopActionSchema = z.enum(SLOP_ACTIONS);
export type SlopAction = z.infer<typeof slopActionSchema>;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const text = (max: number) => z.string().min(1).max(max).refine(nonBlank);

export const slopPlanItemSchema = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^slop-[a-z0-9][a-z0-9-]*$/, 'expected a slop plan item id'),
  smell: slopSmellSchema,
  path: repoRelativePathSchema,
  summary: text(1000),
  action: slopActionSchema,
});
export type SlopPlanItem = z.infer<typeof slopPlanItemSchema>;

export const slopPlanSchema = z
  .strictObject({
    items: z.array(slopPlanItemSchema).max(64),
  })
  .refine((plan) => new Set(plan.items.map((item) => item.id)).size === plan.items.length, {
    error: 'slop plan item ids must be unique',
    path: ['items'],
  });
export type SlopPlan = z.infer<typeof slopPlanSchema>;

export const slopSnapshotSchema = z
  .strictObject({
    base: gitObjectIdSchema,
    diffSha256: sha256Schema,
    filesChanged: z.int().nonnegative(),
    files: z.array(repoRelativePathSchema).max(10_000),
  })
  .refine(
    (snapshot) =>
      snapshot.files.length === snapshot.filesChanged &&
      new Set(snapshot.files).size === snapshot.files.length,
    { error: 'snapshot files must be unique and match filesChanged', path: ['files'] },
  );
export type SlopSnapshot = z.infer<typeof slopSnapshotSchema>;

/** Canonical snapshot identity shared by the cleanup engine and its result schema. */
export const sameSlopSnapshot = (left: SlopSnapshot, right: SlopSnapshot): boolean => {
  if (
    left.base !== right.base ||
    left.diffSha256 !== right.diffSha256 ||
    left.filesChanged !== right.filesChanged ||
    left.files.length !== right.files.length
  ) {
    return false;
  }
  const leftFiles = [...left.files].sort();
  const rightFiles = [...right.files].sort();
  return leftFiles.every((path, index) => path === rightFiles[index]);
};

export const slopPassResultSchema = z
  .strictObject({
    changedFiles: z.array(repoRelativePathSchema).max(10_000),
    evidenceIds: z.array(evidenceIdSchema).max(64).default([]),
    notes: text(2000).optional(),
  })
  .refine(
    (result) =>
      new Set(result.changedFiles).size === result.changedFiles.length &&
      new Set(result.evidenceIds).size === result.evidenceIds.length,
    { error: 'cleanup paths and evidence ids must be unique' },
  );
export type SlopPassResult = z.infer<typeof slopPassResultSchema>;

export interface SlopPlannerInput {
  readonly context: RunContext;
  readonly source: SlopSnapshot;
  readonly scope: readonly string[];
  readonly signal: AbortSignal;
}

/** The planner is read-only; the engine validates every planned path against the scope. */
export interface SlopPlannerPort {
  plan(input: SlopPlannerInput): Promise<unknown>;
}

export interface SlopApplyInput {
  readonly context: RunContext;
  readonly item: SlopPlanItem;
  readonly pass: number;
  readonly source: SlopSnapshot;
  readonly signal: AbortSignal;
}

/** The executor owns edits; it must never touch paths outside the declared scope. */
export interface SlopExecutorPort {
  apply(input: SlopApplyInput): Promise<unknown>;
}

/**
 * The workspace owns the baseline snapshot and a rollback that reverts only edits made by this
 * cleanup. The engine verifies the restored snapshot and reruns the baseline validators.
 */
export interface SlopWorkspacePort {
  snapshot(signal: AbortSignal): Promise<unknown>;
  rollback(signal: AbortSignal): Promise<void>;
}

export interface SlopOptions {
  readonly workspace: SlopWorkspacePort;
  readonly planner: SlopPlannerPort;
  readonly executor: SlopExecutorPort;
  readonly validator: ValidatorPort;
  readonly clock?: ClockPort;
  /** Bounds the whole cleanup; rollback has its own shorter bound. */
  readonly timeoutMs?: number;
}

export const slopValidatorSpecsSchema = z
  .array(validatorSpecSchema)
  .min(1)
  .max(16)
  .refine(
    (specs) => new Set(specs.map((spec) => spec.validatorId)).size === specs.length,
    'validator ids must be unique',
  );
