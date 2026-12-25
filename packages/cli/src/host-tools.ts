import path from 'node:path';

import {
  NodeGitPort,
  advisorProviderSchema,
  evaluateAdvisorRequest,
  evaluateGitAction,
  gitActionKindSchema,
  notificationChannelSchema,
  runProcess,
  sendNotification,
  type AdvisorDiscovery,
} from '@droidkit/core';

import { emit, emitError, errorMessage, flagValue, hasFlag } from './args.js';
import type { CliIo } from './plan-card.js';

const invalid = (io: CliIo, json: boolean, command: string, message: string): number => {
  emitError(io, json, command, 'invalid-input', message);
  return 2;
};

/** Checks the configuration by default; `--send` performs one real test delivery. */
export const notificationsCommand = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const json = hasFlag(rest, '--json');
  const channel = notificationChannelSchema.safeParse(flagValue(rest, '--channel') ?? 'webhook');
  if (!channel.success) return invalid(io, json, 'notifications', 'unknown --channel');
  const secretEnvRef = flagValue(rest, '--secret-env');
  if (secretEnvRef !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(secretEnvRef)) {
    return invalid(io, json, 'notifications', '--secret-env must name an uppercase variable');
  }
  const send = hasFlag(rest, '--send');
  const now = Date.now();
  const config = {
    enabled: hasFlag(rest, '--enabled'),
    channel: channel.data,
    ...(secretEnvRef === undefined ? {} : { secretEnvRef }),
    maxRetries: 2,
    timeoutMs: 5_000,
    rateLimitPerMinute: 10,
  };
  const result = await sendNotification(
    config,
    {
      eventId: `cli-check-${String(now)}`,
      runId: 'cli-check',
      kind: 'test-delivery',
      summary: 'DroidKit notification test',
      at: new Date(now).toISOString(),
    },
    { seenEventIds: new Set(), recentDeliveryTimestampsMs: [] },
    { dryRun: !send },
  );
  emit(
    io,
    json,
    { schemaVersion: 1, channel: channel.data, sent: result.delivered, ...result },
    `notifications: ${result.status} - ${result.message}\n`,
  );
  return result.delivered || result.status === 'ready' ? 0 : 3;
};

const ADVISOR_COMMANDS: Partial<Record<string, string>> = { claude: 'claude', gemini: 'gemini' };

const discoverAdvisor = async (
  provider: AdvisorDiscovery['provider'],
): Promise<AdvisorDiscovery> => {
  const command = ADVISOR_COMMANDS[provider];
  if (command === undefined) return { provider, available: false };
  try {
    const result = await runProcess({
      command,
      args: ['--version'],
      cwd: process.cwd(),
      timeoutMs: 10_000,
      maxStdoutBytes: 4096,
      maxStderrBytes: 4096,
    });
    const version = result.stdout.trim().split('\n')[0]?.slice(0, 128) ?? '';
    return result.status === 'exited' && result.code === 0
      ? { provider, available: true, executable: command, version }
      : { provider, available: false };
  } catch {
    return { provider, available: false };
  }
};

/** Evaluates the consent gate against the CLI found on this machine. It never sends the prompt. */
export const askCommand = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const json = hasFlag(rest, '--json');
  const provider = advisorProviderSchema.safeParse(flagValue(rest, '--provider') ?? 'claude');
  if (!provider.success) return invalid(io, json, 'ask', 'unknown --provider');
  const discovery = await discoverAdvisor(provider.data);
  const decision = evaluateAdvisorRequest(
    {
      provider: provider.data,
      prompt: flagValue(rest, '--prompt') ?? 'connectivity check',
      scopePaths: [],
      optIn: hasFlag(rest, '--opt-in'),
      dataSharingConsent: hasFlag(rest, '--consent'),
      timeoutMs: 60_000,
    },
    discovery,
  );
  const execution = 'not implemented: DroidKit does not send prompts to external advisors yet';
  emit(
    io,
    json,
    { schemaVersion: 1, ...decision, discovery, executed: false, execution },
    `ask: ${decision.status} (${decision.code}) - ${decision.message}\n${execution}\n`,
  );
  return 3;
};

export const gitMasterCommand = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const json = hasFlag(rest, '--json');
  const action = gitActionKindSchema.safeParse(flagValue(rest, '--action') ?? 'status');
  if (!action.success) return invalid(io, json, 'git-master', 'unknown --action');
  const project = path.resolve(flagValue(rest, '--project') ?? process.cwd());
  const files = (flagValue(rest, '--files') ?? '')
    .split(',')
    .map((file) => file.trim().replaceAll('\\', '/'))
    .filter((file) => file.length > 0);
  try {
    const git = new NodeGitPort();
    const [status, branch] = await Promise.all([
      git.status(project),
      runProcess({
        command: 'git',
        args: ['branch', '--show-current'],
        cwd: project,
        timeoutMs: 10_000,
      }),
    ]);
    const branchName = flagValue(rest, '--branch') ?? branch.stdout.trim();
    const message = flagValue(rest, '--message');
    const approvedBy = flagValue(rest, '--approved-by');
    const decision = evaluateGitAction({
      action: action.data,
      files,
      unownedDirtyFiles: status.files.filter((file) => !files.includes(file)).slice(0, 500),
      protectedBranches: ['main', 'master'],
      explicitApproval: hasFlag(rest, '--explicit-approval'),
      ...(branchName.length === 0 ? {} : { branch: branchName }),
      ...(message === undefined ? {} : { commitMessage: message }),
      ...(approvedBy === undefined ? {} : { approvedBy }),
    });
    emit(
      io,
      json,
      {
        schemaVersion: 1,
        ...decision,
        executed: false,
        repository: { head: status.head, branch: branchName, dirtyFiles: status.files },
      },
      [
        `git-master: allowed=${String(decision.allowed)} (${decision.mode}); policy check only, nothing was executed`,
        ...decision.reasons,
        `dirty files: ${String(status.files.length)}`,
        '',
      ].join('\n'),
    );
    return decision.allowed ? 0 : 3;
  } catch (error) {
    emitError(io, json, 'git-master', 'io', errorMessage(error));
    return 1;
  }
};
