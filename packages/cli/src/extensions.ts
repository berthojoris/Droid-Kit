import path from 'node:path';

import {
  CORE_VERSION,
  LEGACY_SURFACE_CATALOG,
  evaluateWorkstreamsGate,
  lookupLegacySurface,
  planSetup,
  pluginCatalog,
  resolveCodeGraphMode,
  runProcess,
  validateSparkshellRequest,
} from '@droidkit/core';
import { selectDroidBackend, type BackendPreference } from '@droidkit/droid-adapter';

import { emit, emitError, errorMessage, flagValue, hasFlag } from './args.js';
import { doctorCommand } from './doctor.js';
import { askCommand, gitMasterCommand, notificationsCommand } from './host-tools.js';
import { hudCommand, supervisionCommand } from './monitor.js';
import type { CliIo } from './plan-card.js';

export const extendedCommand = async (
  argv: readonly string[],
  io: CliIo,
): Promise<number | undefined> => {
  const head = argv[0];
  const rest = argv.slice(1);
  const json = hasFlag(rest, '--json');

  if (head === 'legacy') {
    const target = rest.find((arg) => !arg.startsWith('--'));
    if (target !== undefined) {
      const entry = lookupLegacySurface(target);
      if (entry === undefined) {
        io.writeErr(
          json
            ? `${JSON.stringify({ error: { code: 'not-found', message: `unknown legacy surface: ${target}` } })}\n`
            : `dk legacy: unknown legacy surface "${target}"\n`,
        );
        return 3;
      }
      emit(
        io,
        json,
        entry,
        `${entry.legacyName} (${entry.status}) -> ${entry.replacement}\n${entry.guidance}\n`,
      );
      return 0;
    }
    emit(
      io,
      json,
      { schemaVersion: 1, entries: LEGACY_SURFACE_CATALOG },
      `${LEGACY_SURFACE_CATALOG.map((e) => `${e.legacyName} (${e.status}) -> ${e.replacement}`).join('\n')}\n`,
    );
    return 0;
  }

  if (head === 'catalog') {
    io.writeOut(`${JSON.stringify(pluginCatalog(CORE_VERSION), null, 2)}\n`);
    return 0;
  }

  if (head === 'hud') return hudCommand(rest, io);

  if (head === 'supervision') return supervisionCommand(rest, io);

  if (head === 'workstreams') {
    const decision = evaluateWorkstreamsGate({
      enabled: hasFlag(rest, '--enabled'),
      orgAllowed: hasFlag(rest, '--org-allowed'),
      remoteConsent: hasFlag(rest, '--consent'),
    });
    emit(io, json, decision, `workstreams: ${decision.status} — ${decision.message}\n`);
    return decision.allowed ? 0 : 3;
  }

  if (head === 'code-intel') {
    const sub = rest[0];
    if (sub === 'codegraph') {
      const mode = resolveCodeGraphMode(process.env['DK_CODEGRAPH_MODE']);
      emit(io, json, { schemaVersion: 1, mode }, `codegraph mode: ${mode}\n`);
      return 0;
    }
    if (sub === 'sparkshell') {
      const sep = rest.indexOf('--');
      const commandArgv = sep >= 0 ? rest.slice(sep + 1) : rest.slice(1);
      const check = validateSparkshellRequest({
        argv: commandArgv,
        maxOutputBytes: 65_536,
        timeoutMs: 15_000,
      });
      if (!check.valid) {
        io.writeErr(
          json
            ? `${JSON.stringify({ error: { code: 'invalid-input', message: check.reason } })}\n`
            : `dk code-intel sparkshell: ${check.reason}\n`,
        );
        return 2;
      }
      try {
        const result = await runProcess({
          command: check.request.argv[0] ?? '',
          args: check.request.argv.slice(1),
          cwd: path.resolve(flagValue(sep >= 0 ? rest.slice(0, sep) : [], '--project') ?? '.'),
          timeoutMs: check.request.timeoutMs,
          maxStdoutBytes: check.request.maxOutputBytes,
          maxStderrBytes: check.request.maxOutputBytes,
        });
        emit(
          io,
          json,
          {
            schemaVersion: 1,
            argv: check.request.argv,
            status: result.status,
            exitCode: result.code,
            durationMs: result.durationMs,
            outputTruncated: result.outputTruncated,
            stdout: result.stdout,
            stderr: result.stderr,
          },
          `${result.stdout}${result.stderr}sparkshell: ${result.status} exit=${String(result.code)}\n`,
        );
        return result.status === 'exited' && result.code === 0 ? 0 : 1;
      } catch (error) {
        emitError(io, json, 'code-intel sparkshell', 'io', errorMessage(error));
        return 1;
      }
    }
    io.writeErr('dk code-intel: expected subcommand "codegraph" or "sparkshell"\n');
    return 2;
  }

  if (head === 'notifications') return notificationsCommand(rest, io);

  if (head === 'ask') return askCommand(rest, io);

  if (head === 'git-master') return gitMasterCommand(rest, io);

  if (head === 'setup') {
    const scope = flagValue(rest, '--scope') === 'user' ? 'user' : 'project';
    const targetRoot = path.resolve(flagValue(rest, '--project') ?? process.cwd());
    const plan = await planSetup({
      scope,
      projectRoot: targetRoot,
      homeDir: process.env['USERPROFILE'] ?? process.env['HOME'] ?? targetRoot,
      version: CORE_VERSION,
      mergeAgents: !hasFlag(rest, '--no-merge-agents'),
    });
    emit(
      io,
      json,
      { schemaVersion: 1, dryRun: true, scope, changed: plan.changed, actions: plan.actions },
      `dk setup (dry-run, scope=${scope}): changed=${String(plan.changed)}\n`,
    );
    return 0;
  }

  if (head === 'auth') {
    const rawPref = flagValue(rest, '--backend') ?? 'auto';
    if (rawPref !== 'auto' && rawPref !== 'exec' && rawPref !== 'sdk') {
      io.writeErr(
        json
          ? `${JSON.stringify({ error: { code: 'invalid-input', message: `invalid --backend value: ${rawPref}` } })}\n`
          : `dk auth: invalid --backend value "${rawPref}" (expected auto, exec or sdk)\n`,
      );
      return 2;
    }
    const preference: BackendPreference = rawPref;
    const selection = selectDroidBackend({ preference });
    const payload = {
      schemaVersion: 1,
      ...selection,
      installModalNote:
        'Factory Droid CLI plugins do not support native GUI install-time popups. ' +
        'No FACTORY_API_KEY is needed for the default exec backend; it uses `droid login`. ' +
        'Never store raw API keys in .dk/settings.json or plugin files.',
    };
    emit(
      io,
      json,
      payload,
      `dk auth: backend=${selection.backend} authSource=${selection.authSource} ready=${String(selection.ready)}\n` +
        `${selection.message}\n` +
        (selection.promptRequired
          ? 'next: set FACTORY_API_KEY in your shell environment (PowerShell: $env:FACTORY_API_KEY="<key>") or OS keychain, or use --backend exec.\n'
          : ''),
    );
    return selection.ready ? 0 : 3;
  }

  if (head === 'doctor') return doctorCommand(rest, io);

  return undefined;
};
