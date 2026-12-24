import { randomUUID } from 'node:crypto';

import { sha256Hex } from '../state/canonical.js';

import { ResearchError } from './errors.js';
import { renderResearchMarkdown } from './render.js';
import {
  RESEARCH_DEFAULT_MAX_AGE_DAYS,
  researchArtifactSchema,
  researchIdSchema,
  researchInputSchema,
  type ResearchArtifact,
  type ResearchFreshness,
  type ResearchInput,
  type ResearchSource,
} from './types.js';

const DAY_MS = 86_400_000;

const invalid = (message: string): never => {
  throw new ResearchError('invalid-input', message);
};

const parseInput = (raw: unknown): ResearchInput => {
  const parsed = researchInputSchema.safeParse(raw);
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

export const computeResearchFreshness = (
  sources: readonly ResearchSource[],
  createdAt: string,
  maxAgeDays: number,
): ResearchFreshness => {
  const created = Date.parse(createdAt);
  return {
    assessedAt: createdAt,
    maxAgeDays,
    staleSourceIds: sources
      .filter((source) => {
        if (source.publishedAt === undefined) return false;
        return created - Date.parse(source.publishedAt) > maxAgeDays * DAY_MS;
      })
      .map((source) => source.id),
    undatedSourceIds: sources
      .filter((source) => source.publishedAt === undefined)
      .map((source) => source.id),
  };
};

export const parseResearchArtifact = (raw: unknown): ResearchArtifact => {
  const parsed = researchArtifactSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ResearchError('state-invalid', 'research artifact is invalid');
  }
  return parsed.data;
};

export const assertResearchMarkdown = (artifact: ResearchArtifact, markdown: string): void => {
  if (
    sha256Hex(markdown) !== artifact.markdownSha256 ||
    renderResearchMarkdown(artifact) !== markdown
  ) {
    throw new ResearchError(
      'state-invalid',
      'research Markdown does not match the recorded digest and content',
    );
  }
};

export interface CreatedResearch {
  readonly artifact: ResearchArtifact;
  readonly markdown: string;
}

export const createResearch = (
  rawInput: unknown,
  now: Date,
  newResearchId: () => string = () => randomUUID(),
): CreatedResearch => {
  const at = requireNow(now);
  const input = parseInput(rawInput);
  const researchId = newResearchId();
  if (!researchIdSchema.safeParse(researchId).success) {
    return invalid('research id generator returned an invalid UUID');
  }
  const freshness = computeResearchFreshness(
    input.sources,
    at,
    input.maxSourceAgeDays ?? RESEARCH_DEFAULT_MAX_AGE_DAYS,
  );
  const zeroDigest = '0'.repeat(64);
  let placeholder: ResearchArtifact;
  try {
    placeholder = parseResearchArtifact({
      schemaVersion: 1,
      researchId,
      status: 'complete',
      question: input.question,
      repoContext: input.repoContext,
      sources: input.sources,
      findings: input.findings,
      recommendation: input.recommendation,
      limitations: input.limitations,
      freshness,
      handoff: {
        target: input.handoffTarget,
        source: 'best-practice-research',
        status: 'ready',
        executionAuthorized: false,
        evidenceSha256: zeroDigest,
      },
      markdownSha256: zeroDigest,
      createdAt: at,
    });
  } catch {
    return invalid('research input does not form a valid citation record');
  }
  const markdown = renderResearchMarkdown(placeholder);
  const markdownSha256 = sha256Hex(markdown);
  const artifact = parseResearchArtifact({
    ...placeholder,
    markdownSha256,
    handoff: { ...placeholder.handoff, evidenceSha256: markdownSha256 },
  });
  return { artifact, markdown };
};
