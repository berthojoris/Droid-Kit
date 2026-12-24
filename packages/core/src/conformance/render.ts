import type { PlanCard, PlanCardReceipt } from './types.js';

const escapeInline = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\`*_[\]~|]/g, '\\$&');

const inline = (value: string): string =>
  escapeInline(value.replaceAll('\r\n', ' ').replaceAll('\r', ' ').replaceAll('\n', ' '));

const renderReceipt = (receipt: PlanCardReceipt): string[] => {
  const lines = [
    `### ${receipt.role}`,
    `- Verdict: ${receipt.verdict}`,
    `- Reviewer: ${inline(receipt.reviewerIdentity)}`,
  ];
  if (receipt.reviewerSessionId !== undefined) {
    lines.push(`- Reviewer session: \`${inline(receipt.reviewerSessionId)}\``);
  }
  lines.push(
    `- Receipt SHA-256: \`${receipt.receiptSha256}\``,
    `- Reviewed: ${receipt.reviewedAt}`,
  );
  if (receipt.findings.length === 0) {
    lines.push('- Findings: none');
  } else {
    lines.push('- Findings:');
    for (const finding of receipt.findings) {
      lines.push(`  - ${finding.severity}: ${inline(finding.message)}`);
    }
  }
  return lines;
};

export const renderPlanCard = (card: PlanCard): string => {
  const lines: string[] = [
    `# Plan Review Card: ${inline(card.plan.title)}`,
    '',
    `- Plan ID: \`${card.plan.planId}\``,
    `- Run ID: \`${card.plan.runId}\``,
    `- Revision: ${String(card.plan.revision)}`,
    `- Plan SHA-256: \`${card.plan.sha256}\``,
    `- Mode: ${card.plan.mode}`,
    `- Status: ${card.plan.status}`,
    `- Review required: ${card.plan.reviewRequired ? 'yes' : 'no'}`,
    `- Review state: ${card.review.state}`,
    `- Gate: ${card.gate.approved ? 'pass' : 'blocked'}`,
    '',
    '## Summary',
    '',
    inline(card.plan.summary),
    '',
    '## Scope',
    '',
  ];
  lines.push(
    ...(card.plan.affectedPaths.length === 0
      ? ['- None recorded.']
      : card.plan.affectedPaths.map(
          (entry) => `- \`${inline(entry.path)}\`: ${inline(entry.change)}`,
        )),
    '',
    '## Dependency order',
    '',
    ...(card.plan.dependencyOrder.length === 0
      ? ['- None recorded.']
      : card.plan.dependencyOrder.map((entry, index) => `${String(index + 1)}. ${inline(entry)}`)),
    '',
    '## Acceptance criteria',
    '',
  );
  lines.push(
    ...(card.plan.acceptanceCriteria.length === 0
      ? ['- None recorded.']
      : card.plan.acceptanceCriteria.map(
          (entry, index) =>
            `${String(index + 1)}. ${inline(entry.criterion)}\n   - Verify (${entry.kind}): ${inline(entry.verification)}`,
        )),
    '',
    '## Risks',
    '',
  );
  lines.push(
    ...(card.plan.risks.length === 0
      ? ['- None recorded.']
      : card.plan.risks.map(
          (entry) => `- ${inline(entry.risk)}\n  - Mitigation: ${inline(entry.mitigation)}`,
        )),
    '',
    '## Failure and rollback',
    '',
    inline(card.plan.failureAndRollback),
    '',
    '## Independent review',
    '',
  );
  if (card.review.receipts.length === 0) {
    lines.push('- No review receipts recorded.');
  } else {
    for (const receipt of card.review.receipts) {
      lines.push(...renderReceipt(receipt), '');
    }
  }
  if (card.research !== undefined) {
    lines.push(
      '## Research evidence',
      '',
      `- Research ID: \`${card.research.researchId}\``,
      `- Handoff target: ${card.research.handoffTarget}`,
      `- Evidence SHA-256: \`${card.research.evidenceSha256}\``,
      `- Stale sources: ${card.research.staleSourceIds.length === 0 ? 'none' : card.research.staleSourceIds.map(inline).join(', ')}`,
      `- Undated sources: ${card.research.undatedSourceIds.length === 0 ? 'none' : card.research.undatedSourceIds.map(inline).join(', ')}`,
      '- Research is evidence only; it does not authorize execution.',
      '',
    );
  }
  lines.push(
    '## Branch policy',
    '',
    `- Base branch: \`${inline(card.branch.baseBranch)}\``,
    `- Execution branch: \`${inline(card.branch.executionBranch)}\``,
    '- Worktree required: yes',
    '- Push allowed: no',
    '',
    '## Gate',
    '',
    `- Execution authorized (lifecycle evidence): ${card.gate.executionAuthorized ? 'yes' : 'no'}`,
  );
  if (card.gate.blockers.length === 0) {
    lines.push('- Blockers: none');
  } else {
    lines.push(...card.gate.blockers.map((blocker) => `- Blocker: ${inline(blocker)}`));
  }
  if (card.gate.warnings.length === 0) {
    lines.push('- Warnings: none');
  } else {
    lines.push(...card.gate.warnings.map((warning) => `- Warning: ${inline(warning)}`));
  }
  lines.push(
    '- This card is lifecycle evidence, not a host permission or security capability.',
    '- It never edits source, creates a worktree, pushes, or bypasses Droid approval.',
    '',
  );
  return lines.join('\n');
};
