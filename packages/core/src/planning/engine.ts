import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { planIdSchema } from '../domain/index.js';
import { sha256Hex } from '../state/canonical.js';

import { PlanError } from './errors.js';
import { planArtifacts } from './paths.js';
import { renderPlanMarkdown } from './render.js';
import {
  createPlanInputSchema,
  planArtifactSchema,
  planDraftSchema,
  type CreatePlanInput,
  type PlanArtifact,
  type PlanDraft,
} from './types.js';

const invalid = (message: string): never => {
  throw new PlanError('invalid-input', message);
};

const requireNow = (now: Date): string => {
  if (Number.isNaN(now.getTime())) return invalid('clock returned an invalid date');
  return now.toISOString();
};

const parseInput = (raw: unknown): CreatePlanInput => {
  const parsed = createPlanInputSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; ');
    return invalid(details);
  }
  return parsed.data;
};

export const parsePlanArtifact = (raw: unknown): PlanArtifact => {
  const parsed = planArtifactSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; ');
    throw new PlanError('state-invalid', `plan record is invalid: ${details}`);
  }
  return parsed.data;
};

export interface CreatedPlan {
  readonly artifact: PlanArtifact;
  readonly markdown: string;
}

const parseDraft = (raw: unknown): PlanDraft => {
  const parsed = planDraftSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; ');
    return invalid(details);
  }
  return parsed.data;
};

export const createPlan = (
  raw: unknown,
  now: Date,
  newPlanId: () => string = () => `p-${randomUUID()}`,
): CreatedPlan => {
  const at = requireNow(now);
  const input = parseInput(raw);
  const rawPlanId = input.planId ?? newPlanId();
  const parsedPlanId = planIdSchema.safeParse(rawPlanId);
  if (!parsedPlanId.success) return invalid('plan id is not an opaque DroidKit id');
  const planId = parsedPlanId.data;
  const artifacts = planArtifacts(input.projectRoot, planId);
  const markdown = renderPlanMarkdown(input.draft, {
    planId,
    runId: input.runId,
    revision: 0,
    status: 'draft',
  });
  const candidate = {
    schemaVersion: 1 as const,
    plan: {
      schemaVersion: 1 as const,
      planId,
      runId: input.runId,
      revision: 0,
      status: 'draft' as const,
      path: artifacts.markdownPath,
      sha256: sha256Hex(markdown),
      createdAt: at,
    },
    mode: input.draft.mode,
    reviewRequired: input.draft.mode === 'review',
    ...(input.draft.sourceInterview === undefined
      ? {}
      : { sourceInterview: input.draft.sourceInterview }),
    title: input.draft.title,
    summary: input.draft.summary,
    affectedPaths: input.draft.affectedPaths,
    dependencyOrder: input.draft.dependencyOrder,
    acceptanceCriteria: input.draft.acceptanceCriteria,
    failureAndRollback: input.draft.failureAndRollback,
    risks: input.draft.risks,
    complexity: input.draft.complexity,
    nonGoals: input.draft.nonGoals,
    assumptions: input.draft.assumptions,
  };
  const artifact = parsePlanArtifact(candidate);
  if (artifact.plan.path !== path.normalize(artifacts.markdownPath)) {
    return invalid('plan path does not match the project root');
  }
  return { artifact, markdown };
};

/**
 * Advances a plan by one revision without retaining mutable history in the record. The caller
 * must snapshot the previous artifact before replacing the root plan files.
 */
export const createPlanRevision = (
  previousRaw: PlanArtifact,
  rawDraft: unknown,
  projectRoot: string,
  now: Date,
): CreatedPlan => {
  const at = requireNow(now);
  const previous = parsePlanArtifact(previousRaw);
  const draft = parseDraft(rawDraft);
  if (previous.plan.revision >= Number.MAX_SAFE_INTEGER) {
    return invalid('plan revision cannot advance');
  }
  const artifacts = planArtifacts(projectRoot, previous.plan.planId);
  if (previous.plan.path !== path.normalize(artifacts.markdownPath)) {
    return invalid('previous plan path does not match the project root');
  }
  const planRevision = previous.plan.revision + 1;
  const markdown = renderPlanMarkdown(draft, {
    planId: previous.plan.planId,
    runId: previous.plan.runId,
    revision: planRevision,
    status: 'draft',
  });
  const candidate = {
    schemaVersion: 1 as const,
    plan: {
      schemaVersion: 1 as const,
      planId: previous.plan.planId,
      runId: previous.plan.runId,
      revision: planRevision,
      status: 'draft' as const,
      path: artifacts.markdownPath,
      sha256: sha256Hex(markdown),
      createdAt: at,
    },
    mode: draft.mode,
    reviewRequired: draft.mode === 'review',
    ...(draft.sourceInterview === undefined ? {} : { sourceInterview: draft.sourceInterview }),
    title: draft.title,
    summary: draft.summary,
    affectedPaths: draft.affectedPaths,
    dependencyOrder: draft.dependencyOrder,
    acceptanceCriteria: draft.acceptanceCriteria,
    failureAndRollback: draft.failureAndRollback,
    risks: draft.risks,
    complexity: draft.complexity,
    nonGoals: draft.nonGoals,
    assumptions: draft.assumptions,
  };
  const artifact = parsePlanArtifact(candidate);
  if (artifact.plan.path !== path.normalize(artifacts.markdownPath)) {
    return invalid('plan path does not match the project root');
  }
  return { artifact, markdown };
};

export const assertPlanDigest = (artifact: PlanArtifact, markdown: string): void => {
  if (artifact.plan.sha256 !== sha256Hex(markdown)) {
    throw new PlanError('state-invalid', 'plan bytes do not match the recorded digest');
  }
};

export const assertPlanId = (value: string): string => {
  const parsed = planIdSchema.safeParse(value);
  if (!parsed.success) return invalid('plan id is not an opaque DroidKit id');
  return parsed.data;
};
