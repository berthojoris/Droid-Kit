import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { AgentSpec, EngineEvent } from '@droidkit/core';

import { DroidSdkEngine } from '../../src/sdk/engine.js';
import type {
  SdkCreateSessionOptions,
  SdkFacade,
  SdkModelInfo,
  SdkResumeSessionOptions,
  SdkSessionHandle,
  SdkSessionSettings,
  SdkStreamOptions,
} from '../../src/sdk/types.js';

interface FakeSessionOptions {
  readonly messages: readonly unknown[];
  readonly hold?: 'abort' | 'forever';
  readonly wait?: () => Promise<void>;
  readonly waitError?: Error;
}

class FakeSession implements SdkSessionHandle {
  readonly id: string;
  readonly prompts: string[] = [];
  readonly settings: SdkSessionSettings[] = [];
  readonly streamSignals: AbortSignal[] = [];
  interrupts = 0;
  closes = 0;
  waitCalls = 0;

  constructor(
    id: string,
    private readonly options: FakeSessionOptions,
  ) {
    this.id = id;
  }

  stream(prompt: string, options: SdkStreamOptions): AsyncIterable<unknown> {
    this.prompts.push(prompt);
    this.streamSignals.push(options.abortSignal);
    const messages = this.options.messages;
    const hold = this.options.hold ?? null;
    return (async function* () {
      for (const message of messages) yield message;
      if (hold === null) return;
      if (hold === 'abort') {
        await new Promise<void>((resolve) => {
          if (options.abortSignal.aborted) resolve();
          else
            options.abortSignal.addEventListener(
              'abort',
              () => {
                resolve();
              },
              {
                once: true,
              },
            );
        });
        return;
      }
      await new Promise<void>(() => undefined);
    })();
  }

  interrupt(): Promise<void> {
    this.interrupts += 1;
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closes += 1;
    return Promise.resolve();
  }

  updateSettings(settings: SdkSessionSettings): Promise<void> {
    this.settings.push(settings);
    return Promise.resolve();
  }

  async waitForBackgroundWork(): Promise<void> {
    this.waitCalls += 1;
    if (this.options.waitError !== undefined) throw this.options.waitError;
    if (this.options.wait !== undefined) await this.options.wait();
  }
}

class FakeFacade implements SdkFacade {
  readonly createCalls: SdkCreateSessionOptions[] = [];
  readonly resumeCalls: { id: string; options?: SdkResumeSessionOptions }[] = [];
  readonly modelCalls: AbortSignal[] = [];
  models: readonly SdkModelInfo[] = [{ id: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol' }];
  listError: Error | undefined;
  nextSession: SdkSessionHandle | undefined;
  createPending = false;

  constructor(private readonly defaultSession: SdkSessionHandle) {}

  createSession(options: SdkCreateSessionOptions): Promise<SdkSessionHandle> {
    this.createCalls.push(options);
    if (this.createPending) return new Promise<SdkSessionHandle>(() => undefined);
    return Promise.resolve(this.nextSession ?? this.defaultSession);
  }

  resumeSession(sessionId: string, options?: SdkResumeSessionOptions): Promise<SdkSessionHandle> {
    this.resumeCalls.push(options === undefined ? { id: sessionId } : { id: sessionId, options });
    return Promise.resolve(this.nextSession ?? this.defaultSession);
  }

  listModels(options: SdkStreamOptions): Promise<readonly SdkModelInfo[]> {
    this.modelCalls.push(options.abortSignal);
    if (this.listError !== undefined) return Promise.reject(this.listError);
    return Promise.resolve(this.models);
  }
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  const directories = temporaryDirectories.splice(0);
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const setup = async (
  sessionOptions: FakeSessionOptions,
  id = 'sdk-session-1',
): Promise<{
  directory: string;
  engine: DroidSdkEngine;
  facade: FakeFacade;
  session: FakeSession;
  spec: AgentSpec;
}> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dk-sdk-adapter-'));
  temporaryDirectories.push(directory);
  await writeFile(path.join(directory, 'prompt.md'), 'do the task', 'utf8');
  const session = new FakeSession(id, sessionOptions);
  const facade = new FakeFacade(session);
  const engine = new DroidSdkEngine({
    loadSdk: () => Promise.resolve(facade),
    requestTimeoutMs: 2_000,
  });
  const spec: AgentSpec = {
    role: 'executor',
    cwd: directory,
    allowedTools: ['Read', 'Grep'],
    modelId: 'gpt-6.1-sol',
    autonomy: 'low',
    effort: 'medium',
    timeoutMs: 2_000,
    taskId: 'T015',
    promptRef: 'prompt.md',
  };
  return { directory, engine, facade, session, spec };
};

const collect = async (
  engine: DroidSdkEngine,
  spec: AgentSpec,
): Promise<{ events: EngineEvent[]; ref: Awaited<ReturnType<DroidSdkEngine['start']>> }> => {
  const ref = await engine.start(spec, new AbortController().signal);
  const events: EngineEvent[] = [];
  for await (const event of engine.events(ref, new AbortController().signal)) events.push(event);
  return { ref, events };
};

const waitFor = async (predicate: () => boolean, timeoutMs = 1_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition was not reached');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

describe('DroidSdkEngine', () => {
  it('maps the SDK stream, owns the session settings and closes the session', async () => {
    const { engine, facade, session, spec } = await setup({
      messages: [
        { type: 'assistant', text: 'hello' },
        { type: 'tool_call', name: 'Read', toolUseId: 'call-1' },
        { type: 'tool_result', toolName: 'Read', toolUseId: 'call-1', isError: false },
        {
          type: 'result',
          success: true,
          subtype: 'success',
          text: 'done',
          tokenUsage: { inputTokens: 5, outputTokens: 3 },
        },
      ],
    });

    const { ref, events } = await collect(engine, spec);

    expect(ref).toEqual({ id: 'sdk-session-1', backend: 'sdk' });
    const createCall = facade.createCalls[0];
    expect(createCall).toMatchObject({
      cwd: spec.cwd,
      modelId: 'gpt-6.1-sol',
      autonomy: 'low',
      effort: 'medium',
      allowedTools: ['Read', 'Grep'],
    });
    expect(createCall?.abortSignal).toBeInstanceOf(AbortSignal);
    expect(session.prompts).toEqual(['do the task']);
    expect(events.map((event) => event.type)).toEqual([
      'session',
      'message',
      'tool',
      'tool',
      'usage',
      'result',
    ]);
    expect(events[1]).toMatchObject({ type: 'message', text: 'hello' });
    expect(events[2]).toMatchObject({ type: 'tool', phase: 'started', name: 'Read' });
    expect(events[3]).toMatchObject({ type: 'tool', phase: 'completed', name: 'Read' });
    expect(events[4]).toMatchObject({ type: 'usage', inputTokens: 5, outputTokens: 3 });
    expect(events[5]).toMatchObject({ type: 'result', status: 'pass', summary: 'done' });
    expect(session.closes).toBe(1);
    expect(session.waitCalls).toBe(1);
  });

  it('fails closed on a malformed known event instead of reporting a pass', async () => {
    const { engine, spec, session } = await setup({
      messages: [{ type: 'assistant', text: 42 }],
    });

    const { events } = await collect(engine, spec);

    expect(events).toEqual([
      expect.objectContaining({ type: 'session', status: 'started' }),
      expect.objectContaining({ type: 'error', code: 'sdk-protocol', retryable: false }),
      expect.objectContaining({ type: 'result', status: 'unknown' }),
    ]);
    expect(session.closes).toBe(1);
  });

  it('cancels a turn on abort, asks the SDK to interrupt and never reports a pass', async () => {
    const { engine, spec, session } = await setup({
      messages: [{ type: 'assistant', text: 'working' }],
      hold: 'abort',
    });
    const controller = new AbortController();
    const ref = await engine.start(spec, controller.signal);
    const iterator = engine.events(ref, controller.signal)[Symbol.asyncIterator]();

    expect((await iterator.next()).value).toMatchObject({ type: 'session' });
    expect((await iterator.next()).value).toMatchObject({ type: 'message' });
    controller.abort();
    const remaining: EngineEvent[] = [];
    for (;;) {
      const next = await iterator.next();
      if (next.done === true) break;
      remaining.push(next.value);
    }

    expect(remaining).toEqual([
      expect.objectContaining({ type: 'result', status: 'fail', summary: 'SDK turn cancelled' }),
    ]);
    expect(session.interrupts).toBeGreaterThanOrEqual(1);
    expect(session.closes).toBe(1);
  });

  it('does not report a passing result until SDK background work settles', async () => {
    let release: (() => void) | undefined;
    const background = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { engine, spec, session } = await setup({
      messages: [{ type: 'result', success: true, subtype: 'success', text: 'turn done' }],
      wait: async () => background,
    });
    const ref = await engine.start(spec, new AbortController().signal);
    const seen: EngineEvent[] = [];
    const consuming = (async () => {
      for await (const event of engine.events(ref, new AbortController().signal)) seen.push(event);
    })();

    await waitFor(() => session.waitCalls === 1);
    expect(seen.some((event) => event.type === 'result')).toBe(false);
    release?.();
    await consuming;

    expect(seen.map((event) => event.type)).toEqual(['session', 'result']);
    expect(seen[1]).toMatchObject({ type: 'result', status: 'pass', summary: 'turn done' });
    expect(session.closes).toBe(1);
  });

  it('reports an unknown result when background work fails after a turn result', async () => {
    const { engine, spec } = await setup({
      messages: [{ type: 'result', success: true, subtype: 'success', text: 'turn done' }],
      waitError: new Error('background failed'),
    });

    const { events } = await collect(engine, spec);

    expect(events).toEqual([
      expect.objectContaining({ type: 'session' }),
      expect.objectContaining({ type: 'error', code: 'sdk-stream', retryable: true }),
      expect.objectContaining({ type: 'result', status: 'unknown' }),
    ]);
  });

  it('times out a stalled stream without closing on a false pass', async () => {
    const { engine, spec, session } = await setup({ messages: [], hold: 'forever' });
    const timed: AgentSpec = { ...spec, timeoutMs: 30 };

    const { events } = await collect(engine, timed);

    expect(events).toEqual([
      expect.objectContaining({ type: 'session' }),
      expect.objectContaining({ type: 'error', code: 'timeout', retryable: true }),
      expect.objectContaining({ type: 'result', status: 'unknown' }),
    ]);
    expect(session.closes).toBe(1);
  });

  it('discovers SDK capabilities only after listing models', async () => {
    const { engine, facade } = await setup({ messages: [] });

    const report = await engine.discover();

    expect(report).toMatchObject({
      backend: 'sdk',
      supported: ['session', 'stream', 'interrupt', 'tools', 'usage'],
    });
    expect(facade.modelCalls).toHaveLength(1);

    facade.listError = new Error('no credential');
    await expect(engine.discover()).rejects.toMatchObject({ code: 'capability-unavailable' });
  });

  it('resumes with settings and refuses a different session id', async () => {
    const { engine, spec, session, facade } = await setup({ messages: [] });
    const resumed = await engine.resume(
      { id: 'sdk-session-1', backend: 'sdk' },
      spec,
      new AbortController().signal,
    );

    expect(resumed).toEqual({ id: 'sdk-session-1', backend: 'sdk' });
    const resumeCall = facade.resumeCalls[0];
    expect(resumeCall).toMatchObject({ id: 'sdk-session-1' });
    expect(resumeCall?.options?.abortSignal).toBeInstanceOf(AbortSignal);
    expect(session.settings).toEqual([
      { modelId: 'gpt-6.1-sol', autonomy: 'low', effort: 'medium' },
    ]);
    await expect(
      engine.resume({ id: 'sdk-session-1', backend: 'exec' }, spec, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'invalid-input' });

    const other = new FakeSession('different-session', { messages: [] });
    facade.nextSession = other;
    await expect(
      engine.resume({ id: 'other-session', backend: 'sdk' }, spec, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'state-conflict' });
    expect(other.closes).toBe(1);
  });

  it('closes an idle session when interrupted before events are consumed', async () => {
    const { engine, spec, session } = await setup({ messages: [] });
    const ref = await engine.start(spec, new AbortController().signal);

    await engine.interrupt(ref);

    expect(session.interrupts).toBe(1);
    expect(session.closes).toBe(1);
    await expect(
      engine.events(ref, new AbortController().signal)[Symbol.asyncIterator]().next(),
    ).rejects.toMatchObject({ code: 'unknown-session' });
  });

  it('bounds a stalled session open without returning a session', async () => {
    const { facade, spec } = await setup({ messages: [] });
    facade.createPending = true;
    const short = new DroidSdkEngine({
      loadSdk: () => Promise.resolve(facade),
      requestTimeoutMs: 20,
    });

    await expect(short.start(spec, new AbortController().signal)).rejects.toMatchObject({
      code: 'io',
      message: 'SDK session creation timed out',
    });
  });

  it('rejects an aborted start and a malformed prompt boundary', async () => {
    const { engine, spec } = await setup({ messages: [] });
    const aborted = new AbortController();
    aborted.abort();
    await expect(engine.start(spec, aborted.signal)).rejects.toMatchObject({ code: 'aborted' });

    await expect(
      engine.start({ ...spec, cwd: path.dirname(spec.cwd) }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'invalid-input' });
  });
});
