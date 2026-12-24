import { randomUUID } from 'node:crypto';

import { sha256Hex } from '../state/canonical.js';

import { AnalysisError } from './errors.js';
import { renderAnalysisMarkdown } from './render.js';
import {
  analysisArtifactSchema,
  analysisIdSchema,
  analysisInputSchema,
  type AnalysisArtifact,
  type AnalysisInput,
} from './types.js';

const invalid = (message: string): never => {
  throw new AnalysisError('invalid-input', message);
};

const invalidInput = (raw: unknown): AnalysisInput => {
  const parsed = analysisInputSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; ');
    return invalid(details);
  }
  return parsed.data;
};

const requireNow = (now: Date): string => {
  if (Number.isNaN(now.getTime())) return invalid('clock returned an invalid date');
  return now.toISOString();
};

export const parseAnalysisArtifact = (raw: unknown): AnalysisArtifact => {
  const parsed = analysisArtifactSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AnalysisError('state-invalid', 'analysis artifact is invalid');
  }
  return parsed.data;
};

export const assertAnalysisMarkdown = (artifact: AnalysisArtifact, markdown: string): void => {
  if (
    sha256Hex(markdown) !== artifact.markdownSha256 ||
    renderAnalysisMarkdown(artifact) !== markdown
  ) {
    throw new AnalysisError(
      'state-invalid',
      'analysis Markdown does not match the recorded digest and content',
    );
  }
};

export interface CreatedAnalysis {
  readonly artifact: AnalysisArtifact;
  readonly markdown: string;
}

export const createAnalysis = (
  rawInput: unknown,
  now: Date,
  newAnalysisId: () => string = () => randomUUID(),
): CreatedAnalysis => {
  const at = requireNow(now);
  const input = invalidInput(rawInput);
  const analysisId = newAnalysisId();
  if (!analysisIdSchema.safeParse(analysisId).success) {
    return invalid('analysis id generator returned an invalid UUID');
  }
  const zeroDigest = '0'.repeat(64);
  let placeholder: AnalysisArtifact;
  try {
    placeholder = parseAnalysisArtifact({
      schemaVersion: 1,
      analysisId,
      question: input.question,
      scope: input.scope,
      evidence: input.evidence,
      findings: input.findings,
      unknowns: input.unknowns,
      markdownSha256: zeroDigest,
      createdAt: at,
    });
  } catch {
    return invalid('analysis input does not form a valid ranked report');
  }
  const markdown = renderAnalysisMarkdown(placeholder);
  const markdownSha256 = sha256Hex(markdown);
  const artifact = parseAnalysisArtifact({ ...placeholder, markdownSha256 });
  return { artifact, markdown };
};
