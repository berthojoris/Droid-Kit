import path from 'node:path';

import {
  LEGACY_SURFACE_CATALOG,
  evaluateAdvisorRequest,
  evaluateGitAction,
  evaluateNotificationDelivery,
  evaluateWorkstreamsGate,
  lookupLegacySurface,
  planSetup,
  renderHud,
  resolveCodeGraphMode,
  scanSupervisionRuns,
  validateSparkshellRequest,
  type AdvisorProvider,
  type GitActionKind,
  type HudPreset,
  type NotificationChannel,
} from '@droidkit/core';

import {
  selectDroidBackend,
  type BackendPreference,
} from '@droidkit/droid-adapter';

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

  if (head === 'hud') {
    const presetRaw = flagValue(rest, '--preset') ?? 'focused';
    const preset: HudPreset =
      presetRaw === 'minimal' || presetRaw === 'full' ? presetRaw : 'focused';
    const state = {
      status: 'idle' as const,
      activeWorkers: 0,
      pendingTasks: 0,
      completedTasks: 0,
      elapsedSeconds: 0,
      freshness: 'fresh' as const,
      observedAt: new Date().toISOString(),
      costCoverage: 'unknown' as const,
    };
    emit(io, json, { schemaVersion: 1, preset, state }, renderHud(state, preset));
    return 0;
  }

  if (head === 'supervision') {
    const projectRoot = path.resolve(flagValue(rest, '--project') ?? process.cwd());
    const report = scanSupervisionRuns(projectRoot, [], { now: new Date().toISOString() });
    emit(
      io,
      json,
      report,
      `dk supervision: scanned ${String(report.runCount)} run(s) in ${report.projectScope} (read-only)\n`,
    );
    return 0;
  }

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
      emit(
        io,
        json,
        { schemaVersion: 1, valid: true, argv: check.request.argv },
        `sparkshell argv validated: ${check.request.argv.join(' ')}\n`,
      );
      return 0;
    }
    io.writeErr('dk code-intel: expected subcommand "codegraph" or "sparkshell"\n');
    return 2;
  }

  if (head === 'notifications') {
    const channelRaw = (flagValue(rest, '--channel') ?? 'webhook') as NotificationChannel;
    const secretEnvRef = flagValue(rest, '--secret-env');
    const decision = evaluateNotificationDelivery(
      {
        enabled: hasFlag(rest, '--enabled'),
        channel: channelRaw,
        ...(secretEnvRef !== undefined ? { secretEnvRef } : {}),
        maxRetries: 2,
        timeoutMs: 5_000,
        rateLimitPerMinute: 10,
      },
      {
        eventId: 'cli-check-1',
        runId: 'cli-check',
        kind: 'test-delivery',
        summary: 'DroidKit notification configuration check',
        at: new Date().toISOString(),
      },
      { seenEventIds: new Set(), recentDeliveryTimestampsMs: [], nowMs: Date.now() },
    );
    emit(io, json, decision, `notifications: ${decision.status} — ${decision.reason}\n`);
    return decision.deliver ? 0 : 3;
  }

  if (head === 'ask') {
    const providerRaw = (flagValue(rest, '--provider') ?? 'claude') as AdvisorProvider;
    const decision = evaluateAdvisorRequest(
      {
        provider: providerRaw,
        prompt: flagValue(rest, '--prompt') ?? 'connectivity check',
        scopePaths: [],
        optIn: hasFlag(rest, '--opt-in'),
        dataSharingConsent: hasFlag(rest, '--consent'),
        timeoutMs: 60_000,
      },
      { provider: providerRaw, available: false },
    );
    emit(io, json, decision, `ask: ${decision.status} (${decision.code}) — ${decision.message}\n`);
    return decision.allowed ? 0 : 3;
  }

  if (head === 'git-master') {
    const actionRaw = (flagValue(rest, '--action') ?? 'status') as GitActionKind;
    const decision = evaluateGitAction({
      action: actionRaw,
      files: [],
      unownedDirtyFiles: [],
      protectedBranches: ['main', 'master'],
      explicitApproval: hasFlag(rest, '--explicit-approval'),
    });
    emit(io, json, decision, `git-master: allowed=${String(decision.allowed)} (${decision.mode})\n`);
    return decision.allowed ? 0 : 3;
  }

  if (head === 'setup') {
    const scope = flagValue(rest, '--scope') === 'user' ? 'user' : 'project';
    const targetRoot = path.resolve(flagValue(rest, '--project') ?? process.cwd());
    const plan = await planSetup({
      scope,
      projectRoot: targetRoot,
      homeDir: process.env['USERPROFILE'] ?? process.env['HOME'] ?? targetRoot,
      version: '0.0.0',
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

  if (head === 'doctor') {
    const selection = selectDroidBackend({ preference: 'auto' });
    const payload = {
      schemaVersion: 1,
      installedReady: true,
      runtimeReady: selection.backend === 'exec' ? true : selection.ready,
      productionReady: false,
      activeBackend: selection.backend,
      authSource: selection.authSource,
      requiresFactoryApiKey: selection.requiresFactoryApiKey,
      note: selection.message,
    };
    emit(
      io,
      json,
      payload,
      `dk doctor: installedReady=true runtimeReady=${String(payload.runtimeReady)} productionReady=false\n` +
        `backend: ${selection.backend} (authSource=${selection.authSource}, requiresFactoryApiKey=${String(selection.requiresFactoryApiKey)})\n` +
        `${selection.message}\n`,
    );
    return 0;
  }

  return undefined;
};
