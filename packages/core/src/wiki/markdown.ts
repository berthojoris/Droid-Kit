import { wikiEntrySchema, type WikiEntry } from './engine.js';

const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n?/;

/** Renders one entry as Markdown. Front-matter values are JSON, which is also valid YAML. */
export const renderWikiMarkdown = (raw: WikiEntry): string => {
  const entry = wikiEntrySchema.parse(raw);
  return [
    '---',
    `title: ${JSON.stringify(entry.title)}`,
    `tags: ${JSON.stringify(entry.tags)}`,
    `source: ${JSON.stringify(entry.source)}`,
    `updatedAt: ${JSON.stringify(entry.updatedAt)}`,
    '---',
    '',
    `${entry.body.trimEnd()}\n`,
  ].join('\n');
};

const parseScalar = (raw: string): unknown => {
  const value = raw.trim();
  try {
    return JSON.parse(value) as unknown;
  } catch {
    if (value.startsWith('[') && value.endsWith(']')) {
      return value
        .slice(1, -1)
        .split(',')
        .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
        .filter((item) => item.length > 0);
    }
    return value;
  }
};

/**
 * Reads a wiki note. Hand-written notes without front matter are accepted: the title falls back
 * to the first heading and then the slug. Unknown front-matter keys are ignored.
 */
export const parseWikiMarkdown = (
  slug: string,
  markdown: string,
  fallbackUpdatedAt: string,
): WikiEntry => {
  const text = markdown.replaceAll('\r\n', '\n');
  const match = FRONT_MATTER.exec(text);
  const fields = new Map<string, unknown>();
  for (const line of (match?.[1] ?? '').split('\n')) {
    const separator = line.indexOf(':');
    if (separator > 0) {
      fields.set(line.slice(0, separator).trim(), parseScalar(line.slice(separator + 1)));
    }
  }
  const body = (match === null ? text : text.slice(match[0].length)).trim();
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  return wikiEntrySchema.parse({
    slug,
    title: fields.get('title') ?? heading ?? slug,
    tags: fields.get('tags') ?? [],
    source: fields.get('source') ?? 'local',
    body,
    updatedAt: fields.get('updatedAt') ?? fallbackUpdatedAt,
  });
};
