import { DesignError } from './errors.js';
import {
  DESIGN_DOCUMENT_MAX_BYTES,
  DESIGN_SECTION_DEFINITIONS,
  DESIGN_STATUS_LABELS,
  type DesignDocument,
  type DesignSection,
  type DesignSectionId,
  type DesignStatus,
  type DesignValidation,
  type DesignValidationIssue,
} from './types.js';

interface FenceMarker {
  readonly character: string;
  readonly length: number;
}

interface MutableSection {
  readonly title: string;
  readonly canonicalId: DesignSectionId | null;
  readonly line: number;
  readonly bodyLines: string[];
}

const normalizeTitle = (value: string): string => value.trim().replace(/\s+/g, ' ').toLowerCase();

const SECTION_BY_TITLE = new Map(
  DESIGN_SECTION_DEFINITIONS.map((section) => [normalizeTitle(section.title), section] as const),
);
const SECTION_TITLE_BY_ID = new Map(
  DESIGN_SECTION_DEFINITIONS.map((section) => [section.id, section.title] as const),
);

const normalizeStatus = (value: string): DesignStatus | null => {
  const normalized = value
    .trim()
    .replace(/[\s_-]+/g, ' ')
    .toLowerCase();
  if (normalized === 'draft') return 'draft';
  if (normalized === 'active') return 'active';
  if (normalized === 'needs refresh') return 'needs-refresh';
  return null;
};

const openingFence = (line: string): FenceMarker | null => {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  if (match?.[1] === undefined) return null;
  return { character: match[1][0] ?? '', length: match[1].length };
};

const closesFence = (line: string, fence: FenceMarker): boolean => {
  const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return (
    match?.[1] !== undefined && match[1][0] === fence.character && match[1].length >= fence.length
  );
};

const linesOutsideFences = (body: string): string[] => {
  const lines: string[] = [];
  let fence: FenceMarker | null = null;
  let inComment = false;
  for (const line of body.split('\n')) {
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    if (inComment) {
      if (line.includes('-->')) inComment = false;
      continue;
    }
    const commentStart = line.indexOf('<!--');
    if (commentStart >= 0) {
      if (!line.includes('-->', commentStart + 4)) inComment = true;
      continue;
    }
    const opening = openingFence(line);
    if (opening !== null) {
      fence = opening;
      continue;
    }
    lines.push(line);
  }
  return lines;
};

const sectionFromMutable = (section: MutableSection): DesignSection => ({
  title: section.title,
  canonicalId: section.canonicalId,
  line: section.line,
  body: section.bodyLines.join('\n').trim(),
});

const collectStatusValues = (sections: readonly DesignSection[]): string[] => {
  const values: string[] = [];
  for (const section of sections) {
    if (section.canonicalId !== 'source-of-truth') continue;
    for (const line of linesOutsideFences(section.body)) {
      const match = /^ {0,3}(?:[-*+]\s+)?Status\s*:\s*(.*?)\s*$/i.exec(line);
      if (match?.[1] !== undefined) values.push(match[1]);
    }
  }
  return values;
};

/**
 * Parses the structural contract of a Markdown DESIGN document. It accepts unknown H2 sections
 * so a repository can document additional concerns, but only canonical titles map to required ids.
 * Heading and Status lookalikes inside fenced code and HTML comments are ignored.
 */
export const parseDesignDocument = (markdown: string): DesignDocument => {
  const sections: DesignSection[] = [];
  const titleLines: number[] = [];
  const titles: string[] = [];
  let current: MutableSection | null = null;
  let fence: FenceMarker | null = null;
  let inComment = false;

  const flush = (): void => {
    if (current === null) return;
    sections.push(sectionFromMutable(current));
    current = null;
  };

  for (const [index, line] of markdown
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .entries()) {
    if (fence !== null) {
      if (current !== null) current.bodyLines.push(line);
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    if (inComment) {
      if (line.includes('-->')) inComment = false;
      continue;
    }
    const commentStart = line.indexOf('<!--');
    if (commentStart >= 0) {
      if (!line.includes('-->', commentStart + 4)) inComment = true;
      continue;
    }
    const opening = openingFence(line);
    if (opening !== null) {
      if (current !== null) current.bodyLines.push(line);
      fence = opening;
      continue;
    }
    const heading = /^ {0,3}(#{1,2})[ \t]+(.+?)[ \t]*$/.exec(line);
    if (heading?.[1] === undefined || heading[2] === undefined) {
      if (current !== null) current.bodyLines.push(line);
      continue;
    }
    const parsedTitle = heading[2]
      .trim()
      .replace(/[ \t]+#+[ \t]*$/, '')
      .trim();
    if (heading[1].length === 1) {
      flush();
      titles.push(parsedTitle);
      titleLines.push(index + 1);
      continue;
    }
    flush();
    const title = parsedTitle;
    const canonical = SECTION_BY_TITLE.get(normalizeTitle(title));
    current = {
      title,
      canonicalId: canonical?.id ?? null,
      line: index + 1,
      bodyLines: [],
    };
  }
  flush();

  const statusValues = collectStatusValues(sections);
  const statuses = statusValues.map(normalizeStatus);
  const distinctStatuses = new Set(
    statuses.filter((value): value is DesignStatus => value !== null),
  );
  const hasInvalidStatus = statuses.some((value) => value === null);
  const status =
    !hasInvalidStatus && distinctStatuses.size === 1 ? ([...distinctStatuses][0] ?? null) : null;

  return {
    title: titles[0] ?? null,
    titleCount: titles.length,
    titleLine: titleLines[0] ?? null,
    status,
    statusValues,
    sections,
    byteLength: Buffer.byteLength(markdown, 'utf8'),
    hasNul: markdown.includes('\u0000'),
  };
};

const issue = (
  issues: DesignValidationIssue[],
  code: DesignValidationIssue['code'],
  message: string,
  section?: DesignSectionId,
): void => {
  issues.push(section === undefined ? { code, message } : { code, message, section });
};

/** Validates the required design structure without judging prose quality or visual decisions. */
export const validateDesignDocument = (markdown: string): DesignValidation => {
  const document = parseDesignDocument(markdown);
  const issues: DesignValidationIssue[] = [];

  if (document.byteLength > DESIGN_DOCUMENT_MAX_BYTES) {
    issue(
      issues,
      'document-too-large',
      `document exceeds ${String(DESIGN_DOCUMENT_MAX_BYTES)} UTF-8 bytes`,
    );
  }
  if (document.hasNul) issue(issues, 'nul-byte', 'document contains a NUL byte');
  if (document.titleCount === 0) {
    issue(issues, 'missing-title', 'document must start with a level-one Design title');
  } else {
    if (document.title !== 'Design') {
      issue(issues, 'invalid-title', 'level-one title must be exactly Design');
    }
    if (document.titleCount > 1) issue(issues, 'multiple-titles', 'document has multiple titles');
  }

  const seen = new Set<DesignSectionId>();
  const duplicateSections: string[] = [];
  let reportedEarlySection = false;
  for (const section of document.sections) {
    if (document.titleLine !== null && section.line < document.titleLine && !reportedEarlySection) {
      issue(issues, 'section-before-title', 'a section appears before the Design title');
      reportedEarlySection = true;
    }
    if (section.canonicalId !== null && section.body.length === 0) {
      const title = SECTION_TITLE_BY_ID.get(section.canonicalId) ?? section.canonicalId;
      issue(
        issues,
        'empty-section',
        `required section has no content: ${title}`,
        section.canonicalId,
      );
    }
    if (section.canonicalId === null) continue;
    if (seen.has(section.canonicalId)) {
      const title = SECTION_TITLE_BY_ID.get(section.canonicalId) ?? section.canonicalId;
      duplicateSections.push(title);
      issue(
        issues,
        'duplicate-section',
        `required section appears more than once: ${title}`,
        section.canonicalId,
      );
      continue;
    }
    seen.add(section.canonicalId);
  }

  const missingSections: DesignSectionId[] = [];
  for (const definition of DESIGN_SECTION_DEFINITIONS) {
    if (!seen.has(definition.id)) {
      missingSections.push(definition.id);
      issue(
        issues,
        'missing-section',
        `required section is missing: ${definition.title}`,
        definition.id,
      );
    }
  }

  if (document.statusValues.length === 0) {
    issue(issues, 'missing-status', 'Source of truth must contain a Status line');
  } else if (document.status === null) {
    issue(
      issues,
      'invalid-status',
      `Status must be one of: ${Object.values(DESIGN_STATUS_LABELS).join(', ')}`,
      'source-of-truth',
    );
  }

  return {
    valid: issues.length === 0,
    document,
    missingSections,
    duplicateSections,
    issues,
  };
};

/**
 * Throws a typed validation error without embedding document contents. Callers that need to repair
 * a document should use validateDesignDocument and inspect the coded issues.
 */
export const assertValidDesignDocument = (markdown: string): DesignValidation => {
  const validation = validateDesignDocument(markdown);
  if (validation.valid) return validation;
  const codes = [...new Set(validation.issues.map((entry) => entry.code))].join(', ');
  throw new DesignError('invalid-input', `DESIGN.md is invalid: ${codes}`, {
    issues: validation.issues,
  });
};

const SECTION_GUIDANCE: Record<Exclude<DesignSectionId, 'source-of-truth'>, string> = {
  brand: 'personality, trust signals, and what the product intentionally avoids',
  'product-goals': 'goals, non-goals, and observable success signals',
  'personas-and-jobs': 'primary users, jobs, contexts, and constraints',
  'information-architecture': 'navigation, screens, routes, and content hierarchy',
  'design-principles': 'decision principles and the tradeoffs they imply',
  'visual-language': 'color, type, spacing, shape, imagery, and motion',
  components: 'owned components, variants, states, and token ownership',
  accessibility: 'target standard, keyboard, focus, contrast, semantics, and sensory needs',
  'responsive-behavior': 'breakpoints, reflow, touch/hover differences, and zoom behavior',
  'interaction-states': 'loading, empty, error, success, disabled, offline, and recovery states',
  'content-voice': 'tone, terminology, labels, errors, and microcopy rules',
  'implementation-constraints': 'framework, tokens, performance, compatibility, and test limits',
  'open-questions': 'unresolved decisions with owner and impact',
};

/** Renders a valid skeleton with explicit TODO guidance; it is not a substitute for local evidence. */
export const renderDesignTemplate = (): string => {
  const lines = [
    '# Design',
    '',
    '## Source of truth',
    '- Status: Draft',
    '- Last reviewed: YYYY-MM-DD',
    '- Product surfaces: TODO',
    '- Evidence reviewed: TODO',
  ];
  for (const definition of DESIGN_SECTION_DEFINITIONS) {
    if (definition.id === 'source-of-truth') continue;
    lines.push('', `## ${definition.title}`, '', `TODO: ${SECTION_GUIDANCE[definition.id]}`);
  }
  return `${lines.join('\n')}\n`;
};
