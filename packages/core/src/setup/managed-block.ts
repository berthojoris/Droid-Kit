import { sha256Hex } from '../state/canonical.js';

import { SetupError } from './types.js';

export const MANAGED_BLOCK_START = '<!-- oh-my-droid:begin -->';
export const MANAGED_BLOCK_END = '<!-- oh-my-droid:end -->';

const START_PATTERN = /^[ \t]*<!-- oh-my-droid:begin -->[ \t]*(?=\r?$)/gm;
const END_PATTERN = /^[ \t]*<!-- oh-my-droid:end -->[ \t]*(?=\r?$)/gm;

export interface ManagedBlockSpan {
  readonly block: string;
  readonly before: string;
  readonly after: string;
}

export type ManagedBlockInspection =
  { readonly status: 'absent' } | { readonly status: 'present'; readonly span: ManagedBlockSpan };

export const detectNewline = (text: string): '\n' | '\r\n' =>
  text.includes('\r\n') ? '\r\n' : '\n';

/**
 * The block is deliberately small: it tells Droid where OMD's durable rules live without
 * duplicating the plugin manifest or long workflow documentation into every AGENTS.md.
 */
export const renderManagedBlock = (version: string, newline: '\n' | '\r\n' = '\n'): string => {
  const lines = [
    MANAGED_BLOCK_START,
    '## Oh My Droid',
    '',
    `Managed by Oh My Droid ${version}. Setup replaces edits inside this block.`,
    '',
    '- Use the `omd-*` skills for orchestrated workflows and the `omd-*` droids for isolated roles.',
    '- Keep runtime state under `.omd/` and do not edit generated plugin files by hand.',
    "- Never bypass host permissions, approval prompts, or the repository's own rules.",
    MANAGED_BLOCK_END,
  ];
  return lines.join(newline);
};

const markerMatches = (pattern: RegExp, text: string): readonly RegExpMatchArray[] => {
  pattern.lastIndex = 0;
  return [...text.matchAll(pattern)];
};

/**
 * Reads the single managed block without rewriting anything. Duplicate, unbalanced or nested
 * markers are conflicts: guessing which region OMD owns could overwrite user instructions.
 */
export const inspectManagedBlock = (text: string): ManagedBlockInspection => {
  const starts = markerMatches(START_PATTERN, text);
  const ends = markerMatches(END_PATTERN, text);
  if (starts.length === 0 && ends.length === 0) {
    if (text.includes(MANAGED_BLOCK_START) || text.includes(MANAGED_BLOCK_END)) {
      throw new SetupError(
        'conflict',
        'AGENTS.md contains an Oh My Droid marker that is not on its own line',
        { reason: 'managed-block-malformed' },
      );
    }
    return { status: 'absent' };
  }
  if (starts.length !== 1 || ends.length !== 1) {
    throw new SetupError(
      'conflict',
      'AGENTS.md contains duplicate or unbalanced Oh My Droid managed-block markers',
      { reason: 'managed-block-malformed' },
    );
  }

  const start = starts[0];
  const end = ends[0];
  if (start === undefined || end === undefined || start.index === undefined) {
    throw new SetupError('conflict', 'AGENTS.md managed-block markers could not be located', {
      reason: 'managed-block-malformed',
    });
  }
  const endIndex = end.index;
  if (endIndex === undefined || endIndex < start.index) {
    throw new SetupError('conflict', 'AGENTS.md managed-block markers are out of order', {
      reason: 'managed-block-malformed',
    });
  }

  const blockEnd = endIndex + end[0].length;
  return {
    status: 'present',
    span: {
      block: text.slice(start.index, blockEnd),
      before: text.slice(0, start.index),
      after: text.slice(blockEnd),
    },
  };
};

export const managedBlockHash = (block: string): string => sha256Hex(block);

export const appendManagedBlock = (existing: string, block: string): string => {
  const newline = detectNewline(existing);
  if (existing.length === 0) return `${block}${newline}`;

  let prefix = existing;
  if (!prefix.endsWith(newline)) prefix += newline;
  if (!prefix.endsWith(`${newline}${newline}`)) prefix += newline;
  return `${prefix}${block}${newline}`;
};
