import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  DESIGN_COMMAND_MARKDOWN,
  DESIGN_DOCUMENT_MAX_BYTES,
  DESIGN_SECTION_DEFINITIONS,
  DesignError,
  assertValidDesignDocument,
  designSkillMarkdown,
  parseDesignDocument,
  renderDesignTemplate,
  validateDesignDocument,
} from '../../src/index.js';

const ROOT_DESIGN = readFileSync(
  fileURLToPath(new URL('../../../../DESIGN.md', import.meta.url)),
  'utf8',
);

const validTemplate = renderDesignTemplate().replace('Status: Draft', 'Status: Active');

const issueCodes = (markdown: string): string[] =>
  validateDesignDocument(markdown).issues.map((entry) => entry.code);

describe('DESIGN.md contract', () => {
  it('validates the repository-owned canonical design document', () => {
    const validation = validateDesignDocument(ROOT_DESIGN);
    expect(validation.valid).toBe(true);
    expect(validation.issues).toEqual([]);
    expect(validation.missingSections).toEqual([]);
    expect(validation.document.title).toBe('Design');
    expect(validation.document.status).toBe('active');
    expect(validation.document.titleCount).toBe(1);
    const canonicalIds = validation.document.sections.flatMap((section) =>
      section.canonicalId === null ? [] : [section.canonicalId],
    );
    expect(canonicalIds).toEqual(DESIGN_SECTION_DEFINITIONS.map((section) => section.id));
  });

  it('renders a complete draft skeleton that the validator accepts', () => {
    const template = renderDesignTemplate();
    const validation = validateDesignDocument(template);
    expect(validation.valid).toBe(true);
    expect(validation.document.status).toBe('draft');
    expect(validation.document.sections).toHaveLength(DESIGN_SECTION_DEFINITIONS.length);
  });

  it('keeps canonical section ids and titles unique and stable', () => {
    expect(new Set(DESIGN_SECTION_DEFINITIONS.map((section) => section.id)).size).toBe(
      DESIGN_SECTION_DEFINITIONS.length,
    );
    expect(new Set(DESIGN_SECTION_DEFINITIONS.map((section) => section.title)).size).toBe(
      DESIGN_SECTION_DEFINITIONS.length,
    );
  });

  it('normalizes CRLF and a UTF-8 BOM without changing the contract', () => {
    const normalized = `\uFEFF${validTemplate.replace(/\n/g, '\r\n')}`;
    const validation = validateDesignDocument(normalized);
    expect(validation.valid).toBe(true);
    expect(validation.document.status).toBe('active');
    expect(validation.document.byteLength).toBe(Buffer.byteLength(normalized, 'utf8'));
  });

  it('ignores headings and status lookalikes inside fenced code', () => {
    const fenced = validTemplate
      .replace('## Brand\n', '## Brand\n\n```md\n## Accessibility\nStatus: TBD\n```\n')
      .replace('- Status: Active\n', '- Status: Active\n\n```md\nStatus: Draft\n```\n');
    const validation = validateDesignDocument(fenced);
    expect(validation.valid).toBe(true);
    expect(
      validation.document.sections.filter((section) => section.title === 'Accessibility'),
    ).toHaveLength(1);
    expect(validation.document.statusValues).toEqual(['Active']);
  });

  it('allows an extra H2 section without weakening the required contract', () => {
    const extra = `${validTemplate}\n## Additional evidence\n\nKeep this note.\n`;
    const validation = validateDesignDocument(extra);
    expect(validation.valid).toBe(true);
    expect(validation.document.sections.at(-1)?.canonicalId).toBeNull();

    const emptyExtra = `${validTemplate}\n## Notes\n\n`;
    expect(validateDesignDocument(emptyExtra).valid).toBe(true);
  });

  it('accepts CommonMark heading indentation and optional closing hashes', () => {
    const commonmark = validTemplate
      .replace('# Design\n', '   # Design #\n')
      .replace('## Brand\n', '## Brand ##\n')
      .replace('## Accessibility\n', '   ## Accessibility\n');
    const validation = validateDesignDocument(commonmark);
    expect(validation.valid).toBe(true);
    expect(validation.document.title).toBe('Design');
    expect(validation.missingSections).toEqual([]);
  });

  it('ignores headings and status lines inside HTML comments', () => {
    const commented = validTemplate
      .replace('## Brand\n', '<!--\n## Accessibility\nStatus: Draft\n-->\n## Brand\n')
      .replace('- Status: Active\n', '- Status: Active\n<!-- Status: Draft -->\n');
    const validation = validateDesignDocument(commented);
    expect(validation.valid).toBe(true);
    expect(validation.document.statusValues).toEqual(['Active']);
    expect(
      validation.document.sections.filter((section) => section.title === 'Accessibility'),
    ).toHaveLength(1);

    const allCommentedOut = `# Design\n\n<!--\n${validTemplate}\n-->\n`;
    const emptyValidation = validateDesignDocument(allCommentedOut);
    expect(emptyValidation.valid).toBe(false);
    expect(emptyValidation.missingSections).toContain('accessibility');
  });

  it('preserves fenced section content while ignoring its heading lookalikes', () => {
    const fencedOnly = validTemplate.replace(
      /(## Components\n)[\s\S]*?(?=\n## )/,
      '$1\n```ts\nconst component = true;\n```\n',
    );
    const validation = validateDesignDocument(fencedOnly);
    expect(validation.valid).toBe(true);
    const components = validation.document.sections.find(
      (section) => section.canonicalId === 'components',
    );
    expect(components?.body).toContain('const component = true;');
  });

  it('rejects duplicate required sections and required-section omissions', () => {
    const duplicate = `${validTemplate}\n## Accessibility\n\nA second copy.\n`;
    const duplicateValidation = validateDesignDocument(duplicate);
    expect(duplicateValidation.valid).toBe(false);
    expect(duplicateValidation.duplicateSections).toEqual(['Accessibility']);
    expect(issueCodes(duplicate)).toContain('duplicate-section');

    const missing = validTemplate.replace(/\n## Accessibility\n[\s\S]*?(?=\n## )/, '\n');
    const missingValidation = validateDesignDocument(missing);
    expect(missingValidation.valid).toBe(false);
    expect(missingValidation.missingSections).toContain('accessibility');
    expect(issueCodes(missing)).toContain('missing-section');
  });

  it('reports title, status and empty-section problems with stable codes', () => {
    expect(issueCodes(validTemplate.replace('# Design', '# Product design'))).toContain(
      'invalid-title',
    );
    expect(issueCodes(validTemplate.replace('# Design\n', ''))).toContain('missing-title');
    expect(issueCodes(`${validTemplate}\n# Second title\n`)).toContain('multiple-titles');
    expect(issueCodes(validTemplate.replace('- Status: Active\n', ''))).toContain('missing-status');
    expect(issueCodes(validTemplate.replace('- Status: Active', '- Status: TBD'))).toContain(
      'invalid-status',
    );
    const empty = validTemplate.replace(/(## Components\n)[\s\S]*?(?=\n## )/, '$1\n');
    expect(issueCodes(empty)).toContain('empty-section');
    expect(issueCodes(`## Brand\n\nBefore title.\n\n${validTemplate}`)).toContain(
      'section-before-title',
    );
  });

  it('rejects oversized and NUL-containing documents', () => {
    expect(issueCodes(`${validTemplate}${'x'.repeat(DESIGN_DOCUMENT_MAX_BYTES)}`)).toContain(
      'document-too-large',
    );
    expect(issueCodes(`${validTemplate}\u0000`)).toContain('nul-byte');
    expect(validateDesignDocument(`${validTemplate}\u0000`).valid).toBe(false);
  });

  it('throws a typed error with coded issues and no document contents', () => {
    try {
      assertValidDesignDocument(validTemplate.replace('- Status: Active', '- Status: TBD'));
      throw new Error('expected validation to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(DesignError);
      if (!(error instanceof DesignError)) throw error;
      expect(error.code).toBe('invalid-input');
      expect(error.issues.map((entry) => entry.code)).toContain('invalid-status');
      expect(error.issues.every((entry) => !entry.message.includes('TBD'))).toBe(true);
    }
  });

  it('generates an original, actionable native design skill and command', () => {
    const skill = designSkillMarkdown();
    for (const section of DESIGN_SECTION_DEFINITIONS) {
      expect(skill).toContain(`- **${section.title}**`);
    }
    expect(skill).toContain('name: omd-design-contract');
    expect(skill).toContain('WCAG 2.2 AA');
    expect(skill).toContain('Status: Draft');
    expect(skill).toContain('Task: $ARGUMENTS');
    expect(skill).not.toMatch(/\b(?:Codex|OMX)\b/);
    expect(skill).not.toContain('Canonical repo-local DESIGN.md workflow');
    expect(DESIGN_COMMAND_MARKDOWN).toContain('$ARGUMENTS');
    expect(DESIGN_COMMAND_MARKDOWN).toContain('DESIGN.md');
    expect(DESIGN_COMMAND_MARKDOWN).toContain('omd-design-contract');
  });

  it('does not expose prose while parsing headings for structural checks', () => {
    const parsed = parseDesignDocument(validTemplate);
    expect(parsed.sections[0]?.body).toContain('Status: Active');
    expect(parsed.byteLength).toBeGreaterThan(0);
    expect(parsed.hasNul).toBe(false);
  });
});
