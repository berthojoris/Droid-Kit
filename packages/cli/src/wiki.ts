import { lstat, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  lintWikiEntries,
  parseWikiMarkdown,
  realPathInside,
  renderWikiMarkdown,
  searchWikiEntries,
  validateWikiEntryForWrite,
  wikiEntrySchema,
  type WikiEntry,
} from '@droidkit/core';

import { emit, emitError, errorMessage, flagValue, hasFlag } from './args.js';
import type { CliIo } from './plan-card.js';

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

const resolveWikiDir = async (projectRoot: string): Promise<string | undefined> => {
  const wikiDir = path.join(projectRoot, '.dk', 'wiki');
  try {
    await lstat(wikiDir);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  return realPathInside(projectRoot, wikiDir);
};

/** Reads Markdown notes, plus the `.json` entries written by earlier builds. */
const loadWikiEntries = async (projectRoot: string): Promise<WikiEntry[]> => {
  const wikiDir = await resolveWikiDir(projectRoot);
  if (wikiDir === undefined) return [];
  const entries = new Map<string, WikiEntry>();
  const files = (await readdir(wikiDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && /\.(?:json|md)$/.test(entry.name))
    .map((entry) => entry.name)
    // `.json` sorts before `.md`, so a Markdown note replaces its older JSON copy.
    .sort();
  for (const name of files) {
    const file = path.join(wikiDir, name);
    const raw = await readFile(file, 'utf8');
    try {
      const entry = name.endsWith('.md')
        ? parseWikiMarkdown(
            name.slice(0, -'.md'.length),
            raw,
            (await lstat(file)).mtime.toISOString(),
          )
        : wikiEntrySchema.parse(JSON.parse(raw));
      entries.set(entry.slug, entry);
    } catch {
      throw new Error(`wiki file is invalid: ${name} (use a kebab-case name and valid fields)`);
    }
  }
  return [...entries.values()].sort((a, b) => a.slug.localeCompare(b.slug));
};

const slugFrom = (rest: readonly string[]): string => {
  const parsed = wikiEntrySchema.shape.slug.safeParse(flagValue(rest, '--slug'));
  if (!parsed.success) throw new Error('--slug is required and must be kebab-case');
  return parsed.data;
};

const listing = (entries: readonly WikiEntry[], empty: string): string =>
  entries.length === 0 ? empty : `${entries.map((e) => `${e.slug}: ${e.title}`).join('\n')}\n`;

export const wikiCommand = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const json = hasFlag(rest, '--json');
  const sub = rest[0] === undefined || rest[0].startsWith('--') ? 'list' : rest[0];
  const projectRoot = path.resolve(flagValue(rest, '--project') ?? process.cwd());

  try {
    switch (sub) {
      case 'list': {
        const entries = await loadWikiEntries(projectRoot);
        emit(
          io,
          json,
          { schemaVersion: 1, count: entries.length, entries },
          listing(entries, 'dk wiki: no entries found\n'),
        );
        return 0;
      }
      case 'search': {
        const matches = searchWikiEntries(
          await loadWikiEntries(projectRoot),
          flagValue(rest, '--query') ?? '',
          flagValue(rest, '--tag'),
        );
        emit(
          io,
          json,
          { schemaVersion: 1, count: matches.length, entries: matches },
          listing(matches, 'dk wiki search: no matching entries\n'),
        );
        return 0;
      }
      case 'lint': {
        const issues = lintWikiEntries(await loadWikiEntries(projectRoot));
        emit(
          io,
          json,
          { schemaVersion: 1, count: issues.length, issues },
          issues.length === 0
            ? 'dk wiki lint: ok (0 issues)\n'
            : `${issues.map((i) => `[${i.code}] ${i.slug}: ${i.message}`).join('\n')}\n`,
        );
        return issues.length === 0 ? 0 : 1;
      }
      case 'read': {
        const slug = slugFrom(rest);
        const entry = (await loadWikiEntries(projectRoot)).find((e) => e.slug === slug);
        if (entry === undefined) {
          emitError(io, json, 'wiki read', 'not-found', `entry "${slug}" not found`);
          return 3;
        }
        emit(io, json, entry, `# ${entry.title}\n\n${entry.body}\n`);
        return 0;
      }
      case 'add': {
        const slug = slugFrom(rest);
        const title = flagValue(rest, '--title');
        const bodyFile = flagValue(rest, '--body-file');
        const body =
          bodyFile === undefined
            ? flagValue(rest, '--body')
            : await readFile(path.resolve(bodyFile), 'utf8');
        if (title === undefined || body === undefined) {
          throw new Error('--title and one of --body or --body-file are required');
        }
        const entry = validateWikiEntryForWrite({
          slug,
          title,
          tags: (flagValue(rest, '--tags') ?? '')
            .split(',')
            .map((tag) => tag.trim())
            .filter((tag) => tag.length > 0),
          source: 'cli',
          body,
          updatedAt: new Date().toISOString(),
        });
        await mkdir(path.join(projectRoot, '.dk', 'wiki'), { recursive: true });
        const wikiDir = await realPathInside(projectRoot, path.join(projectRoot, '.dk', 'wiki'));
        await writeFile(path.join(wikiDir, `${entry.slug}.md`), renderWikiMarkdown(entry), 'utf8');
        emit(
          io,
          json,
          { schemaVersion: 1, saved: true, path: `.dk/wiki/${entry.slug}.md`, entry },
          `dk wiki add: saved .dk/wiki/${entry.slug}.md\n`,
        );
        return 0;
      }
      case 'delete': {
        const slug = slugFrom(rest);
        if (!hasFlag(rest, '--confirm')) {
          throw new Error('pass --confirm to delete a wiki entry');
        }
        const wikiDir = await resolveWikiDir(projectRoot);
        let deleted = false;
        for (const extension of ['md', 'json']) {
          if (wikiDir === undefined) break;
          try {
            await unlink(path.join(wikiDir, `${slug}.${extension}`));
            deleted = true;
          } catch (error) {
            if (!isMissing(error)) throw error;
          }
        }
        if (!deleted) {
          emitError(io, json, 'wiki delete', 'not-found', `entry "${slug}" not found`);
          return 3;
        }
        emit(
          io,
          json,
          { schemaVersion: 1, deleted: true, slug },
          `dk wiki delete: removed ${slug}\n`,
        );
        return 0;
      }
      default:
        throw new Error(`unknown subcommand "${sub}"`);
    }
  } catch (error) {
    emitError(io, json, 'wiki', 'invalid-input', errorMessage(error));
    return 2;
  }
};
