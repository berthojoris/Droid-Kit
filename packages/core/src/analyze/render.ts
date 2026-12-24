import type { AnalysisArtifact, AnalysisEvidence, AnalysisFinding } from './types.js';

const escapeInline = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\`*_[\]~|]/g, '\\$&');

const escapeBlock = (value: string): string => {
  const lines = value.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
  return lines.map((line) => `> ${escapeInline(line)}`).join('\n');
};

const evidenceRefs = (finding: AnalysisFinding): string =>
  finding.evidenceIds.length === 0
    ? 'none'
    : finding.evidenceIds.map((id) => `\`${id}\``).join(', ');

const renderEvidence = (evidence: AnalysisEvidence): string => {
  const lines = [
    `### \`${evidence.id}\``,
    `- Path: \`${escapeInline(evidence.path)}:${String(evidence.startLine)}-${String(evidence.endLine)}\``,
    '- Excerpt:',
    escapeBlock(evidence.excerpt),
  ];
  return lines.join('\n');
};

export const renderAnalysisMarkdown = (artifact: AnalysisArtifact): string => {
  const lines: string[] = [
    `# Repository Analysis: ${escapeInline(artifact.question)}`,
    '',
    `- Analysis ID: \`${artifact.analysisId}\``,
    `- Created: ${artifact.createdAt}`,
    `- Scope: ${artifact.scope.map((entry) => `\`${escapeInline(entry)}\``).join(', ')}`,
    '- Read-only: no source or repository file was edited by this analysis.',
    '',
    '## Ranked Findings',
    '',
  ];

  for (const finding of artifact.findings) {
    lines.push(
      `### ${String(finding.rank)}. ${escapeInline(finding.statement)}`,
      `- Label: ${finding.label}`,
      `- Confidence: ${finding.confidence}`,
      `- Evidence: ${evidenceRefs(finding)}`,
    );
    if (finding.basis !== undefined) lines.push(`- Basis: ${escapeInline(finding.basis)}`);
    if (finding.nextProbe !== undefined) {
      lines.push(`- Next probe: ${escapeInline(finding.nextProbe)}`);
    }
    lines.push('');
  }

  lines.push('## Evidence', '');
  for (const evidence of artifact.evidence) {
    lines.push(renderEvidence(evidence), '');
  }

  lines.push('## Unknowns / Limits', '');
  if (artifact.unknowns.length === 0) {
    lines.push('No unresolved unknowns were recorded.');
  } else {
    for (const unknown of artifact.unknowns) {
      lines.push(`- ${escapeInline(unknown.statement)}`);
      if (unknown.nextProbe !== undefined) {
        lines.push(`  - Next probe: ${escapeInline(unknown.nextProbe)}`);
      }
    }
  }

  lines.push(
    '',
    '## Boundaries',
    '',
    '- Evidence is shown from the listed repository lines; inference and unknown labels are not facts.',
    '- The report is diagnostic evidence only. It grants no edit, permission or execution authority.',
    '',
  );
  return lines.join('\n');
};
