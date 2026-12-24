export const DESIGN_DOCUMENT_MAX_BYTES = 200_000;

export const DESIGN_STATUSES = ['draft', 'active', 'needs-refresh'] as const;
export type DesignStatus = (typeof DESIGN_STATUSES)[number];

export const DESIGN_STATUS_LABELS = {
  draft: 'Draft',
  active: 'Active',
  'needs-refresh': 'Needs refresh',
} as const satisfies Record<DesignStatus, string>;

export const DESIGN_SECTION_DEFINITIONS = [
  { id: 'source-of-truth', title: 'Source of truth' },
  { id: 'brand', title: 'Brand' },
  { id: 'product-goals', title: 'Product goals' },
  { id: 'personas-and-jobs', title: 'Personas and jobs' },
  { id: 'information-architecture', title: 'Information architecture' },
  { id: 'design-principles', title: 'Design principles' },
  { id: 'visual-language', title: 'Visual language' },
  { id: 'components', title: 'Components' },
  { id: 'accessibility', title: 'Accessibility' },
  { id: 'responsive-behavior', title: 'Responsive behavior' },
  { id: 'interaction-states', title: 'Interaction states' },
  { id: 'content-voice', title: 'Content voice' },
  { id: 'implementation-constraints', title: 'Implementation constraints' },
  { id: 'open-questions', title: 'Open questions' },
] as const;

export type DesignSectionDefinition = (typeof DESIGN_SECTION_DEFINITIONS)[number];
export type DesignSectionId = DesignSectionDefinition['id'];

export interface DesignSection {
  readonly title: string;
  readonly canonicalId: DesignSectionId | null;
  readonly line: number;
  readonly body: string;
}

export interface DesignDocument {
  readonly title: string | null;
  readonly titleCount: number;
  readonly titleLine: number | null;
  readonly status: DesignStatus | null;
  readonly statusValues: readonly string[];
  readonly sections: readonly DesignSection[];
  readonly byteLength: number;
  readonly hasNul: boolean;
}

export const DESIGN_ISSUE_CODES = [
  'document-too-large',
  'nul-byte',
  'missing-title',
  'invalid-title',
  'multiple-titles',
  'section-before-title',
  'missing-section',
  'duplicate-section',
  'empty-section',
  'missing-status',
  'invalid-status',
] as const;
export type DesignIssueCode = (typeof DESIGN_ISSUE_CODES)[number];

export interface DesignValidationIssue {
  readonly code: DesignIssueCode;
  readonly message: string;
  readonly section?: DesignSectionId;
}

export interface DesignValidation {
  readonly valid: boolean;
  readonly document: DesignDocument;
  readonly missingSections: readonly DesignSectionId[];
  readonly duplicateSections: readonly string[];
  readonly issues: readonly DesignValidationIssue[];
}
