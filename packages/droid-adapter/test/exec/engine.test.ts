import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_ENV_ALLOWLIST, type AgentSpec, type EngineEvent } from '@droidkit/core';

import { DroidExecEngine } from '../../src/exec/engine.js';

const fixture = fileURLToPath(new URL('../fixtures/fake-droid-rpc.mjs', import.meta.url));
const temporaryDirectories: string[] = [];

afterEach(async () => {
  const directories = temporaryDirectories.splice(0);
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const setup = async (
  scenario = 'happy',
): Promise<{ engine: DroidExecEngine; spec: AgentSpec; directory: string }> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dk-adapter-'));
  temporaryDirectories.push(directory);
  await writeFile(path.join(directory, 'prompt.md'), `scenario:${scenario}`, 'utf8');
  return {
    directory,
    engine: new DroidExecEngine({
      command: process.execPath,
      commandPrefixArgs: [fixture],
      machineId: 'test-machine',
      requestTimeoutMs: 5_000,
      discoverTimeoutMs: 5_000,
    }),
    spec: {
      role: 'executor',
      cwd: directory,
      allowedTools: ['Read'],
      modelId: 'gpt-6.1-sol',
      autonomy: 'low',
      effort: 'medium',
      timeoutMs: 30_000,
      taskId: 'T016',
      promptRef: 'prompt.md',
    },
  };
};

const collect = async (
  engine: DroidExecEngine,
  spec: AgentSpec,
): Promise<{ ref: Awaited<ReturnType<DroidExecEngine['start']>>; events: EngineEvent[] }> => {
  const ref = await engine.start(spec, new AbortController().signal);
  const events: EngineEvent[] = [];
  for await (const event of engine.events(ref, new AbortController().signal)) {
    events.push(event);
  }
  return { ref, events };
};

describe('DroidExecEngine', () => {
  it('negotiates a JSON-RPC session, maps the turn and ends with a pass', async () => {
    const { engine, spec } = await setup();
    const { ref, events } = await collect(engine, spec);

    expect(ref).toEqual({ id: 'sess_fixture', backend: 'exec' });
    expect(events.map((event) => event.type)).toEqual([
      'session',
      'message',
      'tool',
      'tool',
      'usage',
      'result',
    ]);
    expect(events[0]).toMatchObject({ type: 'session', status: 'started' });
    expect(events[1]).toMatchObject({
      type: 'message',
      role: 'assistant',
      text: 'hello from fixture',
    });
    expect(events[2]).toMatchObject({ type: 'tool', phase: 'started', name: 'Read' });
    expect(events[3]).toMatchObject({ type: 'tool', phase: 'completed', name: 'Read' });
    expect(events[4]).toMatchObject({ type: 'usage', inputTokens: 11, outputTokens: 7 });
    expect(events[5]).toMatchObject({ type: 'result', status: 'pass' });

    await expect(
      engine.events(ref, new AbortController().signal)[Symbol.asyncIterator]().next(),
    ).rejects.toMatchObject({ code: 'unknown-session' });
  });

  it('cancels permission requests by default and never grants a tool', async () => {
    const { engine, spec } = await setup('permission');
    const { events } = await collect(engine, spec);
    const messages = events.filter((event) => event.type === 'message');

    expect(messages).toEqual([
      expect.objectContaining({ type: 'message', role: 'assistant', text: 'selected:cancel' }),
    ]);
    expect(events.at(-1)).toMatchObject({ type: 'result', status: 'pass' });
  });

  it('never escalates an explicit off autonomy or drops scoped tools', async () => {
    const { engine, spec } = await setup('settings');
    const { events } = await collect(engine, {
      ...spec,
      autonomy: 'off',
      allowedTools: ['Read', 'Grep'],
    });
    const message = events.find((event) => event.type === 'message');
    const params = JSON.parse(message?.type === 'message' ? message.text : '{}') as Record<
      string,
      unknown
    >;

    expect(params).toMatchObject({
      modelId: 'gpt-6.1-sol',
      interactionMode: 'auto',
      autonomyLevel: 'off',
      reasoningEffort: 'medium',
      restrictToolIds: ['Read', 'Grep'],
      sessionOriginHint: 'cli_exec',
    });
  });

  it('surfaces a protocol error and an unknown result instead of a false pass', async () => {
    const { engine, spec } = await setup('protocol-error');
    const { events } = await collect(engine, spec);

    expect(events).toEqual([
      expect.objectContaining({ type: 'session' }),
      expect.objectContaining({ type: 'error', code: 'protocol', retryable: false }),
      expect.objectContaining({ type: 'result', status: 'unknown' }),
    ]);
  });

  it('reports an unknown result when the process exits before the turn completes', async () => {
    const { engine, spec } = await setup('exit-before-result');
    const { events } = await collect(engine, spec);

    expect(events.at(-2)).toMatchObject({ type: 'error', code: 'process-exit' });
    expect(events.at(-1)).toMatchObject({ type: 'result', status: 'unknown' });
  });

  it('interrupts a held session and reports a failed turn', async () => {
    const { engine, spec } = await setup('hold');
    const ref = await engine.start(spec, new AbortController().signal);
    const controller = new AbortController();
    const events: EngineEvent[] = [];
    const collecting = (async () => {
      for await (const event of engine.events(ref, controller.signal)) {
        events.push(event);
      }
    })();

    await new Promise((resolve) => setTimeout(resolve, 100));
    await engine.interrupt(ref);
    await collecting;

    expect(events.at(-1)).toMatchObject({ type: 'result', status: 'fail' });
  });

  it('resumes through load_session and marks the session as resumed', async () => {
    const { engine, spec } = await setup();
    const ref = await engine.resume(
      { id: 'sess_fixture', backend: 'exec' },
      spec,
      new AbortController().signal,
    );
    const events: EngineEvent[] = [];
    for await (const event of engine.events(ref, new AbortController().signal)) {
      events.push(event);
    }

    expect(events[0]).toMatchObject({ type: 'session', status: 'started', detail: 'resumed' });
    expect(events.at(-1)).toMatchObject({ type: 'result', status: 'pass' });
    await expect(
      engine.resume({ id: 'sess_fixture', backend: 'sdk' }, spec, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'invalid-input' });
  });

  it('rejects an invalid agent spec before spawning', async () => {
    const { engine, spec } = await setup();

    await expect(
      engine.start({ ...spec, cwd: 'relative' }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'invalid-input' });
  });

  it('rejects a prompt reference that escapes the agent cwd', async () => {
    const { engine, spec } = await setup();

    await expect(
      engine.start({ ...spec, promptRef: '../outside.md' }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'invalid-input' });
  });

  it('times out a JSON-RPC request and does not report success', async () => {
    const { spec } = await setup();
    const engine = new DroidExecEngine({
      command: process.execPath,
      commandPrefixArgs: [fixture],
      requestTimeoutMs: 100,
      env: { ...process.env, DK_FIXTURE_MODE: 'initialize-hold' },
      envAllowlist: [...DEFAULT_ENV_ALLOWLIST, 'DK_FIXTURE_MODE'],
    });

    let caught: unknown;
    try {
      await engine.start(spec, new AbortController().signal);
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'io' });
    expect(caught instanceof Error ? caught.message : '').toContain('timed out');
  });

  it('reports capabilities from droid --version and rejects a missing binary', async () => {
    const discoverEngine = new DroidExecEngine({
      command: process.execPath,
      discoverTimeoutMs: 5_000,
    });
    const report = await discoverEngine.discover();

    expect(report.backend).toBe('exec');
    expect(report.supported).toContain('session');
    expect(report.supported).toContain('interrupt');

    const missing = new DroidExecEngine({
      command: path.join(tmpdir(), 'dk-missing-droid-binary-016'),
      discoverTimeoutMs: 5_000,
    });
    await expect(missing.discover()).rejects.toMatchObject({ code: 'capability-unavailable' });
  });
});
