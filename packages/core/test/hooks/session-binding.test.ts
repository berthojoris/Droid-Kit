import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { bindHookSession, syncHookSessions } from '../../src/hooks/session-binding.js';
import { hookSessionStatePath } from '../../src/hooks/runtime-state.js';
import { hookRuntimeStateSchema, type HookRuntimeState } from '../../src/hooks/types.js';

const RUN = '123e4567-e89b-42d3-a456-426614174000';
const OTHER_RUN = '223e4567-e89b-42d3-a456-426614174000';
const working = { status: 'executing', pendingTasks: 2, cancelled: false } as const;

describe('hook session binding', () => {
  let project: string;

  const read = async (session: string): Promise<HookRuntimeState> =>
    hookRuntimeStateSchema.parse(
      JSON.parse(await readFile(hookSessionStatePath(project, session), 'utf8')),
    );

  const spendOneContinuation = async (session: string): Promise<void> => {
    const state = await read(session);
    await writeFile(
      hookSessionStatePath(project, session),
      JSON.stringify({ ...state, continuation: { ...state.continuation, attempts: 1 } }),
    );
  };

  beforeEach(async () => {
    project = await mkdtemp(path.join(tmpdir(), 'dk-binding-'));
  });

  afterEach(async () => {
    await rm(project, { recursive: true, force: true });
  });

  it('writes the state the Stop hook reads', async () => {
    await bindHookSession(project, 's-1', RUN, working);
    expect(await read('s-1')).toMatchObject({
      sessionId: 's-1',
      runId: RUN,
      status: 'executing',
      pendingTasks: 2,
      continuation: { attempts: 0 },
    });
  });

  it('restores the continuation budget only when the run moved', async () => {
    await bindHookSession(project, 's-1', RUN, working);
    await spendOneContinuation('s-1');

    expect(await syncHookSessions(project, RUN, working)).toBe(1);
    expect((await read('s-1')).continuation.attempts).toBe(1);

    await syncHookSessions(project, RUN, { ...working, pendingTasks: 1 });
    expect((await read('s-1')).continuation.attempts).toBe(0);
  });

  it('updates every session of the run and no other session', async () => {
    await bindHookSession(project, 's-1', RUN, working);
    await bindHookSession(project, 's-2', RUN, working);
    await bindHookSession(project, 's-3', OTHER_RUN, working);
    const cancelled = { status: 'cancelled', pendingTasks: 2, cancelled: true } as const;
    expect(await syncHookSessions(project, RUN, cancelled)).toBe(2);
    expect((await read('s-2')).cancelled).toBe(true);
    expect((await read('s-3')).cancelled).toBe(false);
  });

  it('has nothing to update before a session is bound', async () => {
    expect(await syncHookSessions(project, RUN, working)).toBe(0);
  });

  it('does not write while the hook holds the lock', async () => {
    await bindHookSession(project, 's-1', RUN, working);
    await mkdir(`${hookSessionStatePath(project, 's-1')}.lock`);
    await expect(
      syncHookSessions(project, RUN, { ...working, pendingTasks: 1 }),
    ).rejects.toMatchObject({ code: 'invalid-input' });
    expect((await read('s-1')).pendingTasks).toBe(2);
  });
});
