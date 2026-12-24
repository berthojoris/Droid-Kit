import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';

import {
  PortError,
  agentSpecSchema,
  capabilityReportSchema,
  engineEventSchema,
  realPathInside,
  runProcess,
  startLineProcess,
  systemClock,
  type AgentSpec,
  type CapabilityReport,
  type ClockPort,
  type EngineEvent,
  type EngineEventDraft,
  type EnginePort,
  type LineProcessExit,
  type SessionRef,
} from '@omd/core';

import { DEFAULT_EXEC_PROMPT_FILE_MAX_BYTES, buildExecArgv } from './argv.js';
import {
  RpcEventMapper,
  sessionIdResultSchema,
  type PermissionOption,
  type RpcRequest,
} from './protocol.js';
import { AsyncQueue } from './queue.js';
import { RpcChannel } from './rpc-channel.js';

export interface DroidExecEngineOptions {
  /** Executable name or absolute path; argv is always passed with `shell: false`. */
  readonly command?: string;
  /** Test-only argv prefix placed before `exec`; production leaves this empty. */
  readonly commandPrefixArgs?: readonly string[];
  readonly clock?: ClockPort;
  readonly machineId?: string;
  readonly requestTimeoutMs?: number;
  readonly discoverTimeoutMs?: number;
  readonly permissionDecision?: (request: RpcRequest) => PermissionOption;
  readonly env?: NodeJS.ProcessEnv;
  readonly envAllowlist?: readonly string[];
}

interface ExecRuntimeState {
  exit: LineProcessExit | null;
  protocolError: Error | null;
}

interface ExecSession {
  readonly ref: SessionRef;
  readonly channel: RpcChannel;
  readonly notifications: AsyncQueue<unknown>;
  readonly state: ExecRuntimeState;
  readonly resumed: boolean;
}

class EventFactory {
  constructor(
    private readonly clock: ClockPort,
    private readonly newId: () => string = randomUUID,
  ) {}

  create(draft: EngineEventDraft): EngineEvent {
    return engineEventSchema.parse({
      schemaVersion: 1,
      eventId: this.newId(),
      at: this.clock.now().toISOString(),
      ...draft,
    });
  }
}

const promptPathFor = async (spec: AgentSpec): Promise<string> => {
  if (path.isAbsolute(spec.promptRef)) return spec.promptRef;
  const candidate = path.resolve(spec.cwd, spec.promptRef);
  try {
    return await realPathInside(spec.cwd, candidate);
  } catch (cause) {
    throw new PortError('invalid-input', 'promptRef escapes the agent cwd', cause);
  }
};

const readPrompt = async (spec: AgentSpec): Promise<string> => {
  const promptPath = await promptPathFor(spec);
  let text: string;
  try {
    text = await readFile(promptPath, 'utf8');
  } catch (cause) {
    throw new PortError('invalid-input', 'prompt file cannot be read', cause);
  }
  if (Buffer.byteLength(text, 'utf8') > DEFAULT_EXEC_PROMPT_FILE_MAX_BYTES) {
    throw new PortError('invalid-input', 'prompt file exceeds the one MiB boundary');
  }
  return text;
};

/**
 * Droid CLI engine backed by the documented `stream-jsonrpc` protocol. It never uses a shell,
 * never adds `--skip-permissions-unsafe`, and only reports a result after a turn completes or
 * the process exits. Permission requests default to cancel.
 */
export class DroidExecEngine implements EnginePort {
  readonly backend = 'exec' as const;

  private readonly command: string;
  private readonly commandPrefixArgs: readonly string[];
  private readonly clock: ClockPort;
  private readonly machineId: string;
  private readonly requestTimeoutMs: number;
  private readonly discoverTimeoutMs: number;
  private readonly permissionDecision: DroidExecEngineOptions['permissionDecision'];
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly envAllowlist: readonly string[] | undefined;
  private readonly sessions = new Map<string, ExecSession>();

  constructor(options: DroidExecEngineOptions = {}) {
    this.command = options.command ?? 'droid';
    this.commandPrefixArgs = options.commandPrefixArgs ?? [];
    this.clock = options.clock ?? systemClock;
    this.machineId = options.machineId ?? hostname();
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.discoverTimeoutMs = options.discoverTimeoutMs ?? 10_000;
    this.permissionDecision = options.permissionDecision;
    this.env = options.env;
    this.envAllowlist = options.envAllowlist;
  }

  async discover(): Promise<CapabilityReport> {
    let result: Awaited<ReturnType<typeof runProcess>>;
    try {
      result = await runProcess({
        command: this.command,
        args: ['--version'],
        cwd: process.cwd(),
        timeoutMs: this.discoverTimeoutMs,
        maxStdoutBytes: 4096,
        maxStderrBytes: 4096,
        ...(this.env === undefined ? {} : { env: this.env }),
        ...(this.envAllowlist === undefined ? {} : { envAllowlist: this.envAllowlist }),
      });
    } catch (cause) {
      throw new PortError('capability-unavailable', 'droid executable could not be started', cause);
    }
    if (result.status !== 'exited' || result.code !== 0) {
      throw new PortError('capability-unavailable', `droid --version failed with ${result.status}`);
    }
    if (!/\d+\.\d+\.\d+/.test(result.stdout)) {
      throw new PortError('capability-unavailable', 'droid --version did not report a version');
    }
    return capabilityReportSchema.parse({
      schemaVersion: 1,
      backend: 'exec',
      supported: ['session', 'stream', 'interrupt', 'tools', 'usage'],
      unsupported: ['worktree', 'vision', 'workstreams'],
      checkedAt: this.clock.now().toISOString(),
    });
  }

  async start(spec: AgentSpec, signal: AbortSignal): Promise<SessionRef> {
    return this.open(spec, signal, undefined);
  }

  async resume(ref: SessionRef, spec: AgentSpec, signal: AbortSignal): Promise<SessionRef> {
    if (ref.backend !== 'exec') {
      throw new PortError('invalid-input', 'exec engine cannot resume a non-exec session');
    }
    const existing = this.sessions.get(ref.id);
    if (existing !== undefined) return existing.ref;
    return this.open(spec, signal, ref.id);
  }

  async *events(ref: SessionRef, signal: AbortSignal): AsyncIterable<EngineEvent> {
    const session = this.sessions.get(ref.id);
    if (session === undefined) {
      throw new PortError('unknown-session', `no exec session is registered for ${ref.id}`);
    }
    const mapper = new RpcEventMapper();
    const factory = new EventFactory(this.clock);
    let terminal = false;

    yield factory.create({
      type: 'session',
      status: 'started',
      ...(session.resumed ? { detail: 'resumed' } : {}),
    });

    const onAbort = (): void => {
      void this.interrupt(ref).catch(() => undefined);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();

    try {
      for await (const notification of session.notifications.iterate()) {
        for (const draft of mapper.map(notification)) {
          if (draft.type === 'result') terminal = true;
          yield factory.create(draft);
        }
        if (terminal) break;
      }

      if (!terminal) {
        if (signal.aborted || session.state.exit?.status === 'aborted') {
          yield factory.create({ type: 'result', status: 'fail', summary: 'exec turn cancelled' });
        } else if (session.state.exit?.status === 'timeout') {
          yield factory.create({
            type: 'error',
            code: 'timeout',
            message: 'droid exec exceeded the agent timeout',
            retryable: true,
          });
          yield factory.create({
            type: 'result',
            status: 'unknown',
            summary: 'exec process timed out before a result',
          });
        } else if (session.state.protocolError !== null) {
          yield factory.create({
            type: 'error',
            code: 'protocol',
            message: session.state.protocolError.message.slice(0, 4096),
            retryable: false,
          });
          yield factory.create({
            type: 'result',
            status: 'unknown',
            summary: 'exec protocol ended before a result',
          });
        } else {
          yield factory.create({
            type: 'error',
            code: 'process-exit',
            message: `droid exec exited before a result (${session.state.exit?.status ?? 'unknown'})`,
            retryable: true,
          });
          yield factory.create({
            type: 'result',
            status: 'unknown',
            summary: 'exec process ended before a result',
          });
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      this.sessions.delete(ref.id);
      await session.channel.close();
    }
  }

  async interrupt(ref: SessionRef): Promise<void> {
    const session = this.sessions.get(ref.id);
    if (session === undefined) {
      throw new PortError('unknown-session', `no exec session is registered for ${ref.id}`);
    }
    try {
      await session.channel.request('droid.interrupt_session', { reason: 'user' });
    } catch {
      // A process that already exited has no interrupt target; close below is still safe.
    }
    await session.channel.close();
  }

  private async open(
    spec: AgentSpec,
    signal: AbortSignal,
    resumeSessionId: string | undefined,
  ): Promise<SessionRef> {
    if (signal.aborted) throw new PortError('aborted', 'exec start was cancelled');
    const parsed = agentSpecSchema.safeParse(spec);
    if (!parsed.success) throw new PortError('invalid-input', 'agent spec is invalid');
    const prompt = await readPrompt(parsed.data);

    let transport: ReturnType<typeof startLineProcess>;
    try {
      transport = startLineProcess(
        {
          command: this.command,
          args: [
            ...this.commandPrefixArgs,
            ...buildExecArgv({ spec: parsed.data, outputFormat: 'stream-jsonrpc' }),
          ],
          cwd: parsed.data.cwd,
          signal,
          timeoutMs: parsed.data.timeoutMs,
          maxLineBytes: 1_048_576,
          maxQueuedLines: 4_096,
          ...(this.env === undefined ? {} : { env: this.env }),
          ...(this.envAllowlist === undefined ? {} : { envAllowlist: this.envAllowlist }),
        },
        {},
      );
    } catch (cause) {
      throw new PortError('capability-unavailable', 'droid exec could not be started', cause);
    }

    const notifications = new AsyncQueue<unknown>();
    const state: ExecRuntimeState = { exit: null, protocolError: null };
    const pendingRef: SessionRef = { id: resumeSessionId ?? 'pending', backend: 'exec' };
    let session: ExecSession;
    const channel = new RpcChannel(transport, {
      requestTimeoutMs: this.requestTimeoutMs,
      ...(this.permissionDecision === undefined
        ? {}
        : { permissionDecision: this.permissionDecision }),
      onNotification: (notification) => {
        notifications.push(notification);
      },
      onProtocolError: (error) => {
        state.protocolError = error;
        notifications.close();
      },
      onExit: (exit) => {
        state.exit = exit;
        notifications.close();
      },
    });

    session = {
      ref: pendingRef,
      channel,
      notifications,
      state,
      resumed: resumeSessionId !== undefined,
    };

    try {
      const sessionId = await this.handshake(channel, parsed.data, resumeSessionId);
      const stored: ExecSession = {
        ...session,
        ref: { id: sessionId, backend: 'exec' },
      };
      session = stored;
      this.sessions.set(sessionId, stored);
      await channel.request('droid.add_user_message', {
        text: prompt,
        userMessageSource: 'cli_exec',
      });
      return stored.ref;
    } catch (cause) {
      if (session.ref.id !== 'pending') this.sessions.delete(session.ref.id);
      await channel.close().catch(() => undefined);
      throw cause instanceof PortError
        ? cause
        : new PortError(
            'io',
            cause instanceof Error ? cause.message : 'exec session initialization failed',
            cause,
          );
    }
  }

  private async handshake(
    channel: RpcChannel,
    spec: AgentSpec,
    resumeSessionId: string | undefined,
  ): Promise<string> {
    const settings: Record<string, unknown> = {};
    if (spec.modelId !== undefined) settings['modelId'] = spec.modelId;
    if (spec.autonomy !== undefined && spec.autonomy !== 'inherit') {
      settings['interactionMode'] = 'auto';
      settings['autonomyLevel'] = spec.autonomy;
    }
    if (spec.effort !== undefined) settings['reasoningEffort'] = spec.effort;
    if (spec.allowedTools.length > 0) settings['restrictToolIds'] = [...spec.allowedTools];

    if (resumeSessionId === undefined) {
      const result = await channel.request('droid.initialize_session', {
        machineId: this.machineId,
        cwd: spec.cwd,
        sessionOriginHint: 'cli_exec',
        ...settings,
      });
      const parsed = sessionIdResultSchema.safeParse(result);
      if (!parsed.success) {
        throw new PortError('io', 'droid did not return a valid session id');
      }
      return parsed.data.sessionId;
    }

    const result = await channel.request('droid.load_session', {
      sessionId: resumeSessionId,
      sessionOriginHint: 'cli_exec',
    });
    const parsed = sessionIdResultSchema.safeParse(result);
    if (!parsed.success) {
      throw new PortError('io', 'droid did not return a valid resumed session id');
    }
    if (parsed.data.sessionId !== resumeSessionId) {
      throw new PortError('state-conflict', 'resumed session id does not match the requested id');
    }
    if (Object.keys(settings).length > 0) {
      await channel.request('droid.update_session_settings', settings);
    }
    return parsed.data.sessionId;
  }
}
