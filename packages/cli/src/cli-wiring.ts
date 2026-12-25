import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  applySetup,
  applyUninstall,
  applyUpdate,
  buildSessionTimeline,
  exportSanitizedSessions,
  lintWikiEntries,
  planSetup,
  planUninstall,
  planUpdate,
  searchSessionEvents,
  searchWikiEntries,
  sessionEventRecordSchema,
  summarizeSessionFriction,
  summarizeSessionUsage,
  validateWikiEntryForWrite,
  wikiEntrySchema,
  type SessionEventRecord,
  type WikiEntry,
} from '@droidkit/core';

import type { CliIo } from './plan-card.js';

const hasFlag = (args: readonly string[], name: string): boolean => args.includes(name);

const flagValue = (args: readonly string[], name: string): string | undefined => {
  const index = args.indexOf(name);
  if (index === -1 || index + 1 >= args.length) return undefined;
  return args[index + 1];
};

const emit = (io: CliIo, json: boolean, payload: unknown, text: string): void => {
  io.writeOut(json ? `${JSON.stringify(payload, null, 2)}\n` : text);
};

const loadWikiEntries = async (projectRoot: string): Promise<WikiEntry[]> => {
  const wikiDir = path.join(projectRoot, '.dk', 'wiki');
  let names: string[];
  try {
    names = await readdir(wikiDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const entries: WikiEntry[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const raw = await readFile(path.join(wikiDir, name), 'utf8');
    entries.push(wikiEntrySchema.parse(JSON.parse(raw)));
  }
  return entries.sort((a, b) => a.slug.localeCompare(b.slug));
};

const loadSessionEvents = async (filePath: string): Promise<SessionEventRecord[]> => {
  const raw = JSON.parse(await readFile(filePath, 'utf8')) as unknown;
  const list = Array.isArray(raw) ? raw : [];
  return list.map((item) => sessionEventRecordSchema.parse(item));
};

export const wiredCommand = async (
  argv: readonly string[],
  io: CliIo,
): Promise<number | undefined> => {
  const head = argv[0];
  const rest = argv.slice(1);
  const json = hasFlag(rest, '--json');

  if (head === 'wiki') {
    const sub = rest[0] ?? 'list';
    const projectRoot = path.resolve(flagValue(rest, '--project') ?? process.cwd());
    const wikiDir = path.join(projectRoot, '.dk', 'wiki');

    try {
      if (sub === 'list') {
        const entries = await loadWikiEntries(projectRoot);
        emit(
          io,
          json,
          { schemaVersion: 1, count: entries.length, entries },
          entries.length === 0
            ? 'dk wiki: no entries found\n'
            : `${entries.map((e) => `${e.slug}: ${e.title}`).join('\n')}\n`,
        );
        return 0;
      }

      if (sub === 'search') {
        const query = flagValue(rest, '--query') ?? '';
        const tag = flagValue(rest, '--tag');
        const entries = await loadWikiEntries(projectRoot);
        const matches = searchWikiEntries(entries, query, tag);
        emit(
          io,
          json,
          { schemaVersion: 1, count: matches.length, entries: matches },
          matches.length === 0
            ? 'dk wiki search: no matching entries\n'
            : `${matches.map((e) => `${e.slug}: ${e.title}`).join('\n')}\n`,
        );
        return 0;
      }

      if (sub === 'lint') {
        const entries = await loadWikiEntries(projectRoot);
        const issues = lintWikiEntries(entries);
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

      if (sub === 'read') {
        const slug = flagValue(rest, '--slug');
        if (slug === undefined) {
          io.writeErr('dk wiki read: --slug is required\n');
          return 2;
        }
        const entries = await loadWikiEntries(projectRoot);
        const entry = entries.find((e) => e.slug === slug);
        if (entry === undefined) {
          io.writeErr(`dk wiki read: entry "${slug}" not found\n`);
          return 3;
        }
        emit(io, json, entry, `# ${entry.title}\n\n${entry.body}\n`);
        return 0;
      }

      if (sub === 'add') {
        const slug = flagValue(rest, '--slug');
        const title = flagValue(rest, '--title');
        const body = flagValue(rest, '--body');
        if (slug === undefined || title === undefined || body === undefined) {
          io.writeErr('dk wiki add: --slug, --title and --body are required\n');
          return 2;
        }
        const tagsRaw = flagValue(rest, '--tags') ?? '';
        const tags = tagsRaw
          .split(',')
          .map((t) => t.trim())
          .filter((t) => t.length > 0);
        const entry = validateWikiEntryForWrite({
          slug,
          title,
          tags,
          source: 'cli',
          body,
          updatedAt: new Date().toISOString(),
        });
        await mkdir(wikiDir, { recursive: true });
        await writeFile(path.join(wikiDir, `${entry.slug}.json`), `${JSON.stringify(entry, null, 2)}\n`, 'utf8');
        emit(io, json, { schemaVersion: 1, saved: true, entry }, `dk wiki add: saved ${entry.slug}\n`);
        return 0;
      }

      if (sub === 'delete') {
        const slug = flagValue(rest, '--slug');
        if (slug === undefined) {
          io.writeErr('dk wiki delete: --slug is required\n');
          return 2;
        }
        if (!hasFlag(rest, '--confirm')) {
          io.writeErr('dk wiki delete: pass --confirm to delete a wiki entry\n');
          return 2;
        }
        const target = path.join(wikiDir, `${slug}.json`);
        await unlink(target);
        emit(io, json, { schemaVersion: 1, deleted: true, slug }, `dk wiki delete: removed ${slug}\n`);
        return 0;
      }

      io.writeErr(`dk wiki: unknown subcommand "${sub}"\n`);
      return 2;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      io.writeErr(json ? `${JSON.stringify({ error: { code: 'invalid-input', message: msg } })}\n` : `dk wiki: ${msg}\n`);
      return 2;
    }
  }

  if (head === 'session') {
    const sub = rest[0] ?? 'usage';
    const file = flagValue(rest, '--file');
    if (file === undefined) {
      io.writeErr('dk session: --file <events.json> is required\n');
      return 2;
    }
    try {
      const events = await loadSessionEvents(path.resolve(file));
      if (sub === 'search') {
        const query = flagValue(rest, '--query') ?? '';
        const matches = searchSessionEvents(events, query);
        emit(io, json, { schemaVersion: 1, count: matches.length, events: matches }, `dk session search: ${String(matches.length)} match(es)\n`);
        return 0;
      }
      if (sub === 'usage') {
        const summary = summarizeSessionUsage(events);
        emit(
          io,
          json,
          summary,
          `dk session usage: sessions=${String(summary.sessionCount)} coverage=${summary.coverage} input=${String(summary.knownInputTokens)} output=${String(summary.knownOutputTokens)}\n`,
        );
        return 0;
      }
      if (sub === 'friction') {
        const summary = summarizeSessionFriction(events);
        emit(
          io,
          json,
          summary,
          `dk session friction: denied=${String(summary.deniedCalls)} retries=${String(summary.retries)} errors=${String(summary.errors)} compactions=${String(summary.compactions)}\n`,
        );
        return 0;
      }
      if (sub === 'timeline') {
        const report = buildSessionTimeline(events);
        emit(
          io,
          json,
          report,
          `dk session timeline: matched=${String(report.matchedCount)} coverage=${report.coverage} unionMs=${String(report.totalToolUnionMs)}\n`,
        );
        return 0;
      }
      if (sub === 'export') {
        io.writeOut(exportSanitizedSessions(events));
        return 0;
      }
      io.writeErr(`dk session: unknown subcommand "${sub}"\n`);
      return 2;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      io.writeErr(json ? `${JSON.stringify({ error: { code: 'invalid-input', message: msg } })}\n` : `dk session: ${msg}\n`);
      return 2;
    }
  }

  if (head === 'update' || head === 'uninstall' || (head === 'setup' && hasFlag(rest, '--apply'))) {
    const scope: 'project' | 'user' = flagValue(rest, '--scope') === 'user' ? 'user' : 'project';
    const projectRoot = path.resolve(flagValue(rest, '--project') ?? process.cwd());
    const homeDir = process.env['USERPROFILE'] ?? process.env['HOME'] ?? projectRoot;
    const apply = hasFlag(rest, '--apply');

    try {
      if (head === 'setup') {
        const plan = await planSetup({
          scope,
          projectRoot,
          homeDir,
          version: '0.0.0',
          mergeAgents: !hasFlag(rest, '--no-merge-agents'),
        });
        const result = await applySetup(plan);
        emit(io, json, result, `dk setup (applied, scope=${scope}): changed=${String(result.changed)}\n`);
        return 0;
      }
      if (head === 'update') {
        const plan = await planUpdate({ scope, projectRoot, homeDir, targetVersion: '0.0.0' });
        if (apply) {
          const result = await applyUpdate(plan);
          emit(io, json, result, `dk update (applied, scope=${scope}): changed=${String(result.changed)}\n`);
        } else {
          emit(io, json, { dryRun: true, ...plan }, `dk update (dry-run, scope=${scope}): changed=${String(plan.changed)}\n`);
        }
        return 0;
      }
      const plan = await planUninstall({ scope, projectRoot, homeDir });
      if (apply) {
        const result = await applyUninstall(plan);
        emit(io, json, result, `dk uninstall (applied, scope=${scope}): changed=${String(result.changed)}\n`);
      } else {
        emit(io, json, { dryRun: true, ...plan }, `dk uninstall (dry-run, scope=${scope}): changed=${String(plan.changed)}\n`);
      }
      return 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      io.writeErr(json ? `${JSON.stringify({ error: { code: 'blocked', message: msg } })}\n` : `dk ${head}: ${msg}\n`);
      return 3;
    }
  }

  return undefined;
};
