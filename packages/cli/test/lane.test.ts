import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { AgentSpec, EngineEvent, EnginePort } from '@droidkit/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { runLane } from '../src/workflow/lane.js';
import { keepRenewed } from '../src/workflow/run-state.js';

type Turn = { readonly text: string } | { readonly error: string };

const engineOf = (turns: readonly Turn[]): { engine: EnginePort; specs: AgentSpec[] } => {
  const specs: AgentSpec[] = [];
  const engine: EnginePort = {
    backend: 'exec',
    discover: () => Promise.reject(new Error('not used')),
    start: (spec) => {
      specs.push(spec);
      return Promise.resolve({ id: `s-${String(specs.length)}`, backend: 'exec' });
    },
    resume: (ref) => Promise.resolve(ref),
    interrupt: () => Promise.resolve(),
    // eslint-disable-next-line @typescript-eslint/require-await
    async *events(): AsyncIterable<EngineEvent> {
      const turn = turns[specs.length - 1];
      if (turn === undefined) throw new Error('unexpected turn');
      const base = { schemaVersion: 1 as const, eventId: 'e-1', at: new Date().toISOString() };
      if ('error' in turn) {
        yield { ...base, type: 'result', status: 'fail', summary: turn.error };
        return;
      }
      yield { ...base, type: 'message', role: 'assistant', text: turn.text };
      yield { ...base, type: 'result', status: 'pass' };
    },
  };
  return { engine, specs };
};

describe('runLane', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'dk-lane-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const lane = (engine: EnginePort, writer: boolean) =>
    runLane(
      { engine },
      {
        role: 'executor',
        taskId: 'T1',
        cwd: directory,
        prompt: 'work',
        schema: z.strictObject({ ok: z.boolean() }),
        writer,
        directory,
        signal: new AbortController().signal,
      },
    );

  it('retries a denied writer once, with fewer rights', async () => {
    const { engine, specs } = engineOf([
      { error: 'exec turn permission_rejected' },
      { text: '{"ok":true}' },
    ]);
    expect((await lane(engine, true)).value).toEqual({ ok: true });
    expect(specs.map((spec) => spec.allowedTools.includes('Execute'))).toEqual([true, false]);
    expect(specs.map((spec) => spec.autonomy)).toEqual(['low', 'low']);
  });

  it('does not retry when the denial cannot be answered with fewer rights', async () => {
    const reader = engineOf([{ error: 'exec turn permission_rejected' }]);
    await expect(lane(reader.engine, false)).rejects.toThrow('permission_rejected');
    const denied = { error: 'exec turn permission_rejected' };
    const writer = engineOf([denied, denied]);
    await expect(lane(writer.engine, true)).rejects.toThrow('permission_rejected');
    expect(writer.specs).toHaveLength(2);
  });

  it('does not retry other session failures', async () => {
    const { engine, specs } = engineOf([{ error: 'exec turn failed' }]);
    await expect(lane(engine, true)).rejects.toThrow('exec turn failed');
    expect(specs).toHaveLength(1);
  });
});

describe('keepRenewed', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for a renewal in progress before the caller may release', async () => {
    vi.useFakeTimers();
    let finish: () => void = () => undefined;
    const renew = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const stop = keepRenewed({ renew }, 1000, () => undefined);
    await vi.advanceTimersByTimeAsync(1000);
    expect(renew).toHaveBeenCalledOnce();
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(stopped).toBe(false);
    finish();
    await stopping;
    expect(renew).toHaveBeenCalledOnce();
  });

  it('reports a lost lock', async () => {
    vi.useFakeTimers();
    const lost = vi.fn();
    const stop = keepRenewed({ renew: () => Promise.reject(new Error('lost')) }, 1000, lost);
    await vi.advanceTimersByTimeAsync(1000);
    await stop();
    expect(lost).toHaveBeenCalledOnce();
  });
});
