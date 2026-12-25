import { randomUUID } from 'node:crypto';

import {
  PortError,
  agentSpecSchema,
  capabilityReportSchema,
  engineEventSchema,
  sessionRefSchema,
  systemClock,
  type AgentSpec,
  type CapabilityReport,
  type ClockPort,
  type EngineEvent,
  type EngineEventDraft,
  type EnginePort,
  type SessionRef,
} from '@droidkit/core';

import { readAgentPrompt } from '../prompt.js';
import { loadFactorySdkFacade } from './facade.js';
import { mapSdkStreamMessage } from './mapper.js';
import type { SdkFacade, SdkSessionHandle } from './types.js';

export interface DroidSdkEngineOptions {
  /** Test seam; production lazily imports @factory/droid-sdk/node on first use. */
  readonly loadSdk?: () => Promise<SdkFacade>;
  readonly clock?: ClockPort;
  /** Bounds session creation and model discovery, not the whole agent turn. */
  readonly requestTimeoutMs?: number;
}

interface SdkSession {
  readonly ref: SessionRef;
  readonly handle: SdkSessionHandle;
  readonly prompt: string;
  readonly spec: AgentSpec;
  readonly resumed: boolean;
  streaming: boolean;
}

const abortedError = (message = 'SDK operation was cancelled'): PortError =>
  new PortError('aborted', message);

const throwIfAborted = (signal: AbortSignal): void => {
  if (signal.aborted) throw abortedError();
};

const raceWithAbort = async <T>(promise: Promise<T>, signal: AbortSignal): Promise<T> => {
  throwIfAborted(signal);
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(abortedError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (cause: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      },
    );
  });
};

const closeQuietly = async (handle: SdkSessionHandle): Promise<void> => {
  try {
    await handle.close();
  } catch {
    // A failed close must not replace the turn result already observed.
  }
};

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

/**
 * SDK-backed engine. It uses the public `createSession`/`resumeSession`/`stream` API, keeps the
 * agent cwd and allow-only tool list, auto-cancels permission and question prompts, and waits for
 * SDK background work before reporting a passing result.
 */
export class DroidSdkEngine implements EnginePort {
  readonly backend = 'sdk' as const;

  private readonly loadSdk: () => Promise<SdkFacade>;
  private readonly clock: ClockPort;
  private readonly requestTimeoutMs: number;
  private readonly sessions = new Map<string, SdkSession>();
  private facadePromise: Promise<SdkFacade> | undefined;

  constructor(options: DroidSdkEngineOptions = {}) {
    this.loadSdk = options.loadSdk ?? loadFactorySdkFacade;
    this.clock = options.clock ?? systemClock;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
  }

  async discover(): Promise<CapabilityReport> {
    const facade = await this.facade();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, this.requestTimeoutMs);
    try {
      const models = await raceWithAbort(
        facade.listModels({ abortSignal: controller.signal }),
        controller.signal,
      );
      if (models.length === 0) {
        throw new PortError('capability-unavailable', 'SDK returned no available models');
      }
    } catch (cause) {
      if (cause instanceof PortError && cause.code === 'aborted') {
        throw new PortError('capability-unavailable', 'SDK model discovery timed out', cause);
      }
      throw new PortError(
        'capability-unavailable',
        'SDK authentication or model discovery failed',
        cause,
      );
    } finally {
      clearTimeout(timer);
    }
    return capabilityReportSchema.parse({
      schemaVersion: 1,
      backend: 'sdk',
      supported: ['session', 'stream', 'interrupt', 'tools', 'usage'],
      unsupported: ['worktree', 'vision', 'workstreams'],
      checkedAt: this.clock.now().toISOString(),
    });
  }

  async start(spec: AgentSpec, signal: AbortSignal): Promise<SessionRef> {
    throwIfAborted(signal);
    const parsed = this.parseSpec(spec);
    const prompt = await readAgentPrompt(parsed);
    const facade = await this.facade();
    const controller = new AbortController();
    const onAbort = (): void => {
      controller.abort();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const deadline = { timedOut: false };
    const timer = setTimeout(() => {
      deadline.timedOut = true;
      controller.abort(new Error('sdk-timeout'));
    }, this.requestTimeoutMs);
    let handle: SdkSessionHandle;
    try {
      handle = await raceWithAbort(
        facade.createSession({
          cwd: parsed.cwd,
          allowedTools: [...parsed.allowedTools],
          ...(parsed.modelId === undefined ? {} : { modelId: parsed.modelId }),
          ...(parsed.autonomy === undefined || parsed.autonomy === 'inherit'
            ? {}
            : { autonomy: parsed.autonomy }),
          ...(parsed.effort === undefined ? {} : { effort: parsed.effort }),
          abortSignal: controller.signal,
        }),
        controller.signal,
      );
    } catch (cause) {
      if (signal.aborted) throw abortedError();
      if (deadline.timedOut) {
        throw new PortError('io', 'SDK session creation timed out', cause);
      }
      if (cause instanceof PortError) throw cause;
      throw new PortError('io', 'SDK session could not be created', cause);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
    if (signal.aborted) {
      await closeQuietly(handle);
      throw abortedError();
    }
    const ref = sessionRefSchema.parse({ id: handle.id, backend: 'sdk' });
    const session: SdkSession = {
      ref,
      handle,
      prompt,
      spec: parsed,
      resumed: false,
      streaming: false,
    };
    this.sessions.set(session.ref.id, session);
    return session.ref;
  }

  async resume(ref: SessionRef, spec: AgentSpec, signal: AbortSignal): Promise<SessionRef> {
    if (ref.backend !== 'sdk') {
      throw new PortError('invalid-input', 'SDK engine cannot resume a non-SDK session');
    }
    throwIfAborted(signal);
    const existing = this.sessions.get(ref.id);
    if (existing !== undefined) return existing.ref;
    const parsed = this.parseSpec(spec);
    const prompt = await readAgentPrompt(parsed);
    const facade = await this.facade();
    const controller = new AbortController();
    const onAbort = (): void => {
      controller.abort();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const deadline = { timedOut: false };
    const timer = setTimeout(() => {
      deadline.timedOut = true;
      controller.abort(new Error('sdk-timeout'));
    }, this.requestTimeoutMs);
    let handle: SdkSessionHandle;
    try {
      handle = await raceWithAbort(
        facade.resumeSession(ref.id, { abortSignal: controller.signal }),
        controller.signal,
      );
    } catch (cause) {
      if (signal.aborted) throw abortedError();
      if (deadline.timedOut) {
        throw new PortError('io', 'SDK session resume timed out', cause);
      }
      if (cause instanceof PortError) throw cause;
      throw new PortError('io', 'SDK session could not be resumed', cause);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
    if (handle.id !== ref.id) {
      await closeQuietly(handle);
      throw new PortError('state-conflict', 'SDK resumed a different session id');
    }
    const settings = this.settingsFor(parsed);
    if (settings !== undefined) {
      try {
        await handle.updateSettings(settings);
      } catch (cause) {
        await closeQuietly(handle);
        throw new PortError('io', 'SDK resumed session settings were refused', cause);
      }
    }
    const sessionRef = sessionRefSchema.parse({ id: handle.id, backend: 'sdk' });
    const session: SdkSession = {
      ref: sessionRef,
      handle,
      prompt,
      spec: parsed,
      resumed: true,
      streaming: false,
    };
    this.sessions.set(session.ref.id, session);
    return session.ref;
  }

  async *events(ref: SessionRef, signal: AbortSignal): AsyncIterable<EngineEvent> {
    if (ref.backend !== 'sdk') {
      throw new PortError('invalid-input', 'SDK engine cannot stream a non-SDK session');
    }
    const session = this.sessions.get(ref.id);
    if (session === undefined) {
      throw new PortError('unknown-session', `no SDK session is registered for ${ref.id}`);
    }
    const factory = new EventFactory(this.clock);
    const controller = new AbortController();
    const deadline = { timedOut: false };
    session.streaming = true;
    let terminal = false;
    let terminalDrafts: EngineEventDraft[] | null = null;
    let streamFailure: 'timeout' | 'aborted' | 'stream' | null = null;

    yield factory.create({
      type: 'session',
      status: 'started',
      ...(session.resumed ? { detail: 'resumed' } : {}),
    });

    const requestInterrupt = (): void => {
      void session.handle.interrupt().catch(() => undefined);
    };
    const onAbort = (): void => {
      controller.abort();
      requestInterrupt();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      deadline.timedOut = true;
      controller.abort(new Error('sdk-timeout'));
      requestInterrupt();
    }, session.spec.timeoutMs);

    const stream = session.handle.stream(session.prompt, { abortSignal: controller.signal });
    const iterator = stream[Symbol.asyncIterator]();

    try {
      while (!terminal) {
        const next = await raceWithAbort(iterator.next(), controller.signal);
        if (next.done === true) break;
        const drafts = mapSdkStreamMessage(next.value);
        const resultIndex = drafts.findIndex((draft) => draft.type === 'result');
        const beforeResult = resultIndex === -1 ? drafts : drafts.slice(0, resultIndex);
        for (const draft of beforeResult) yield factory.create(draft);
        if (resultIndex !== -1) {
          terminal = true;
          terminalDrafts = drafts.slice(resultIndex);
        }
      }

      if (terminalDrafts !== null) {
        const result = terminalDrafts.find((draft) => draft.type === 'result');
        if (result?.type === 'result' && result.status === 'pass') {
          const later = await this.waitForBackgroundWork(session, controller.signal);
          if (later !== null) {
            streamFailure = later;
          } else if (controller.signal.aborted) {
            streamFailure = deadline.timedOut ? 'timeout' : 'aborted';
          }
        }
        if (streamFailure === null) {
          for (const draft of terminalDrafts) yield factory.create(draft);
        }
      } else {
        streamFailure = 'stream';
      }

      if (streamFailure !== null) {
        if (streamFailure === 'timeout') {
          yield factory.create({
            type: 'error',
            code: 'timeout',
            message: 'SDK turn exceeded the agent timeout',
            retryable: true,
          });
          yield factory.create({
            type: 'result',
            status: 'unknown',
            summary: 'SDK turn timed out before background work settled',
          });
        } else if (streamFailure === 'aborted') {
          yield factory.create({
            type: 'result',
            status: 'fail',
            summary: 'SDK turn cancelled',
          });
        } else {
          yield factory.create({
            type: 'error',
            code: 'sdk-stream',
            message: 'SDK stream ended before a usable result',
            retryable: true,
          });
          yield factory.create({
            type: 'result',
            status: 'unknown',
            summary: 'SDK stream ended before a result',
          });
        }
      }
    } catch (cause) {
      if (deadline.timedOut) {
        yield factory.create({
          type: 'error',
          code: 'timeout',
          message: 'SDK turn exceeded the agent timeout',
          retryable: true,
        });
        yield factory.create({
          type: 'result',
          status: 'unknown',
          summary: 'SDK turn timed out before a result',
        });
      } else if (signal.aborted || controller.signal.aborted) {
        yield factory.create({
          type: 'result',
          status: 'fail',
          summary: 'SDK turn cancelled',
        });
      } else {
        const protocol = cause instanceof PortError && cause.code === 'io';
        yield factory.create({
          type: 'error',
          code: protocol ? 'sdk-protocol' : 'sdk-stream',
          message: protocol
            ? 'SDK stream event did not match its documented shape'
            : 'SDK stream failed before a result',
          retryable: !protocol,
        });
        yield factory.create({
          type: 'result',
          status: 'unknown',
          summary: 'SDK stream failed before a result',
        });
      }
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      session.streaming = false;
      this.sessions.delete(ref.id);
      void Promise.resolve(iterator.return?.()).catch(() => undefined);
      await closeQuietly(session.handle);
    }
  }

  async interrupt(ref: SessionRef): Promise<void> {
    const session = this.sessions.get(ref.id);
    if (session === undefined) {
      throw new PortError('unknown-session', `no SDK session is registered for ${ref.id}`);
    }
    try {
      await session.handle.interrupt();
    } catch (cause) {
      throw new PortError('io', 'SDK interrupt failed', cause);
    }
    if (!session.streaming) {
      this.sessions.delete(ref.id);
      await closeQuietly(session.handle);
    }
  }

  private async facade(): Promise<SdkFacade> {
    if (this.facadePromise !== undefined) return this.facadePromise;
    this.facadePromise = this.loadSdk().catch((cause: unknown) => {
      this.facadePromise = undefined;
      throw new PortError('capability-unavailable', 'SDK module could not be loaded', cause);
    });
    return this.facadePromise;
  }

  private parseSpec(spec: AgentSpec): AgentSpec {
    const parsed = agentSpecSchema.safeParse(spec);
    if (!parsed.success) throw new PortError('invalid-input', 'agent spec is invalid');
    return parsed.data;
  }

  private settingsFor(spec: AgentSpec):
    | {
        modelId?: string;
        autonomy?: 'off' | 'low' | 'medium' | 'high';
        effort?: 'low' | 'medium' | 'high';
      }
    | undefined {
    const settings: {
      modelId?: string;
      autonomy?: 'off' | 'low' | 'medium' | 'high';
      effort?: 'low' | 'medium' | 'high';
    } = {};
    if (spec.modelId !== undefined) settings.modelId = spec.modelId;
    if (spec.autonomy !== undefined && spec.autonomy !== 'inherit')
      settings.autonomy = spec.autonomy;
    if (spec.effort !== undefined) settings.effort = spec.effort;
    return Object.keys(settings).length === 0 ? undefined : settings;
  }

  /** Null when safe to report the result; otherwise the failure class to report instead. */
  private async waitForBackgroundWork(
    session: SdkSession,
    signal: AbortSignal,
  ): Promise<'timeout' | 'aborted' | 'stream' | null> {
    if (session.handle.waitForBackgroundWork === undefined) return null;
    try {
      await raceWithAbort(session.handle.waitForBackgroundWork({ abortSignal: signal }), signal);
      return null;
    } catch {
      if (signal.aborted) {
        return signal.reason instanceof Error && signal.reason.message === 'sdk-timeout'
          ? 'timeout'
          : 'aborted';
      }
      return 'stream';
    }
  }
}
