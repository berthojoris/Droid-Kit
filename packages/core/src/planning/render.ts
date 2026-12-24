import type { PlanStatus } from '../domain/index.js';

import type { PlanArtifact, PlanDraft } from './types.js';

const listOrNone = (items: readonly string[]): string =>
  items.length === 0 ? '- None recorded.' : items.map((item) => `- ${item}`).join('\n');

export interface PlanRenderMeta {
  readonly planId: string;
  readonly runId: string;
  readonly revision: number;
  readonly status: PlanStatus;
}

/**
 * Deterministic plan Markdown. The digest is computed over these exact bytes and is not embedded,
 * so a plan can be verified without a self-referential hash.
 */
export const renderPlanMarkdown = (draft: PlanDraft, meta: PlanRenderMeta): string => {
  const affected = draft.affectedPaths
    .map((entry) => `- ${entry.path}: ${entry.change}`)
    .join('\n');
  const dependencies = draft.dependencyOrder
    .map((entry, index) => `${String(index + 1)}. ${entry}`)
    .join('\n');
  const criteria = draft.acceptanceCriteria
    .map(
      (entry, index) =>
        `${String(index + 1)}. ${entry.criterion}\n   - Verify (${entry.kind}): ${entry.verification}`,
    )
    .join('\n');
  const risks = draft.risks
    .map((entry) => `- ${entry.risk}\n  - Mitigation: ${entry.mitigation}`)
    .join('\n');
  const source =
    draft.sourceInterview === undefined
      ? 'Source interview: none'
      : `Source interview: ${draft.sourceInterview.interviewId} (spec ${draft.sourceInterview.specSha256})`;
  return [
    `# Plan: ${draft.title}`,
    '',
    `Plan ID: ${meta.planId}`,
    `Run ID: ${meta.runId}`,
    `Revision: ${String(meta.revision)}`,
    `Status: ${meta.status}`,
    `Mode: ${draft.mode}`,
    `Review required: ${draft.mode === 'review' ? 'yes' : 'no'}`,
    source,
    '',
    '## Summary',
    '',
    draft.summary,
    '',
    '## Affected paths',
    '',
    affected,
    '',
    '## Dependency order',
    '',
    dependencies,
    '',
    '## Acceptance criteria',
    '',
    criteria,
    '',
    '## Failure and rollback',
    '',
    draft.failureAndRollback,
    '',
    '## Risks',
    '',
    risks,
    '',
    '## Estimated complexity',
    '',
    draft.complexity,
    '',
    '## Non-goals',
    '',
    listOrNone(draft.nonGoals),
    '',
    '## Assumptions',
    '',
    listOrNone(draft.assumptions),
    '',
  ].join('\n');
};

/** Render an already persisted plan, using its metadata rather than recomputing identity. */
export const renderStoredPlan = (artifact: PlanArtifact): string =>
  renderPlanMarkdown(artifact, {
    planId: artifact.plan.planId,
    runId: artifact.plan.runId,
    revision: artifact.plan.revision,
    status: artifact.plan.status,
  });
