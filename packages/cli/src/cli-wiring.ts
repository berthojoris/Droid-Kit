import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  CORE_VERSION,
  applySetup,
  applyUninstall,
  applyUpdate,
  buildSessionTimeline,
  exportSanitizedSessions,
  planSetup,
  planUninstall,
  planUpdate,
  searchSessionEvents,
  sessionEventRecordSchema,
  summarizeSessionFriction,
  summarizeSessionUsage,
  type SessionEventRecord,
} from '@droidkit/core';

import { emit, flagValue, hasFlag } from './args.js';
import type { CliIo } from './plan-card.js';
import { wikiCommand } from './wiki.js';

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

  if (head === 'wiki') return wikiCommand(rest, io);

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
        emit(
          io,
          json,
          { schemaVersion: 1, count: matches.length, events: matches },
          `dk session search: ${String(matches.length)} match(es)\n`,
        );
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
      io.writeErr(
        json
          ? `${JSON.stringify({ error: { code: 'invalid-input', message: msg } })}\n`
          : `dk session: ${msg}\n`,
      );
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
          version: CORE_VERSION,
          mergeAgents: !hasFlag(rest, '--no-merge-agents'),
        });
        const result = await applySetup(plan);
        emit(
          io,
          json,
          result,
          `dk setup (applied, scope=${scope}): changed=${String(result.changed)}\n`,
        );
        return 0;
      }
      if (head === 'update') {
        const plan = await planUpdate({ scope, projectRoot, homeDir, targetVersion: CORE_VERSION });
        if (apply) {
          const result = await applyUpdate(plan);
          emit(
            io,
            json,
            result,
            `dk update (applied, scope=${scope}): changed=${String(result.changed)}\n`,
          );
        } else {
          emit(
            io,
            json,
            { dryRun: true, ...plan },
            `dk update (dry-run, scope=${scope}): changed=${String(plan.changed)}\n`,
          );
        }
        return 0;
      }
      const plan = await planUninstall({ scope, projectRoot, homeDir });
      if (apply) {
        const result = await applyUninstall(plan);
        emit(
          io,
          json,
          result,
          `dk uninstall (applied, scope=${scope}): changed=${String(result.changed)}\n`,
        );
      } else {
        emit(
          io,
          json,
          { dryRun: true, ...plan },
          `dk uninstall (dry-run, scope=${scope}): changed=${String(plan.changed)}\n`,
        );
      }
      return 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      io.writeErr(
        json
          ? `${JSON.stringify({ error: { code: 'blocked', message: msg } })}\n`
          : `dk ${head}: ${msg}\n`,
      );
      return 3;
    }
  }

  return undefined;
};
