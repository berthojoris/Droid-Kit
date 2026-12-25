import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  HOOK_INPUT_LIMIT_BYTES,
  HOOK_RUNTIME_SOURCE,
  hookRuntimeStateSchema,
  hookSessionStatePath,
  type HookRuntimeState,
} from '@droidkit/core';

const SESSION_ID = 'session-owner';
const RUN_ID = '11111111-1111-4111-8111-111111111111';

interface ProcessResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

describe('generated hook runtime', () => {
  let workspace: string;
  let hookPath: string;

  const state = (overrides: Record<string, unknown> = {}): HookRuntimeState =>
    hookRuntimeStateSchema.parse({
      schemaVersion: 1,
      sessionId: SESSION_ID,
      runId: RUN_ID,
      status: 'executing',
      pendingTasks: 2,
      cancelled: false,
      continuation: {
        attempts: 0,
        maxAttempts: 2,
        cooldownMs: 0,
      },
      ...overrides,
    });

  const payload = (overrides: Record<string, unknown> = {}): string =>
    JSON.stringify({
      session_id: SESSION_ID,
      transcript_path: 'C:/tmp/transcript.jsonl',
      cwd: 'C:/tmp/project',
      permission_mode: 'auto-low',
      hook_event_name: 'Stop',
      stop_hook_active: false,
      tool_execution_count: 2,
      elapsed_time: 1000,
      ...overrides,
    });

  const statePath = (): string => hookSessionStatePath(workspace, SESSION_ID);

  const seed = async (value: HookRuntimeState = state()): Promise<void> => {
    await mkdir(path.dirname(statePath()), { recursive: true });
    await writeFile(statePath(), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  };

  const readState = async (): Promise<HookRuntimeState> => {
    const raw: unknown = JSON.parse(await readFile(statePath(), 'utf8'));
    return hookRuntimeStateSchema.parse(raw);
  };

  const run = async (input: string | Uint8Array): Promise<ProcessResult> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [hookPath], {
        cwd: workspace,
        env: { ...process.env, DROID_PROJECT_DIR: workspace },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('hook runtime timed out'));
      }, 5000);
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      child.stdin.end(input);
    });

  const parseOutput = (stdout: string): { decision?: string; reason?: string } => {
    const raw: unknown = JSON.parse(stdout);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('hook output is not an object');
    }
    return raw;
  };

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'dk hook runtime '));
    hookPath = path.join(workspace, 'dk-hook.mjs');
    await writeFile(hookPath, HOOK_RUNTIME_SOURCE, 'utf8');
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('is a no-op without an owned active run', async () => {
    const missing = await run(payload());
    expect(missing).toEqual({ code: 0, stdout: '', stderr: '' });

    await seed(state({ sessionId: 'someone-else' }));
    expect((await run(payload())).stdout).toBe('');

    await seed(state({ status: 'cancelled' }));
    expect((await run(payload())).stdout).toBe('');
  });

  it('continues an owned run and persists one bounded attempt', async () => {
    await seed();
    const result = await run(payload());
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const output = parseOutput(result.stdout);
    expect(output.decision).toBe('block');
    expect(output.reason).toContain('2 task(s) remain');

    const updated = await readState();
    expect(updated.continuation.attempts).toBe(1);
    expect(updated.continuation.lastContinuationAt).toBeDefined();
  });

  // Ten sequential Node starts exceed the default timeout on Windows; the hook itself is bounded.
  it('honors re-entry, terminal state, empty work, the cap and cooldown', async () => {
    await seed();
    expect((await run(payload({ stop_hook_active: true }))).stdout).toBe('');
    expect((await readState()).continuation.attempts).toBe(0);

    for (const status of ['blocked', 'failed', 'cancelling', 'cancelled', 'completed'] as const) {
      await seed(state({ status }));
      expect((await run(payload())).stdout).toBe('');
    }

    await seed(state({ pendingTasks: 0 }));
    expect((await run(payload())).stdout).toBe('');

    await seed(
      state({
        continuation: { attempts: 2, maxAttempts: 2, cooldownMs: 0 },
      }),
    );
    expect((await run(payload())).stdout).toBe('');

    await seed(
      state({
        continuation: {
          attempts: 1,
          maxAttempts: 2,
          cooldownMs: 30_000,
          lastContinuationAt: new Date(Date.now() - 1000).toISOString(),
        },
      }),
    );
    expect((await run(payload())).stdout).toBe('');

    await seed(
      state({
        continuation: {
          attempts: 1,
          maxAttempts: 2,
          cooldownMs: 30_000,
          lastContinuationAt: new Date(Date.now() - 31_000).toISOString(),
        },
      }),
    );
    expect(parseOutput((await run(payload())).stdout).decision).toBe('block');
    expect((await readState()).continuation.attempts).toBe(2);
  }, 30_000);

  it('stops continuing as soon as a cancel intent exists', async () => {
    await seed();
    const directory = path.join(workspace, '.dk', 'runs', RUN_ID);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'cancel.intent'), '');
    expect((await run(payload())).stdout).toBe('');
    expect((await readState()).continuation.attempts).toBe(0);
  });

  it('tells the model its session id only when a workflow can need it', async () => {
    const announce = async (overrides: Record<string, unknown>): Promise<string> =>
      (await run(payload(overrides))).stdout;
    const start = JSON.parse(await announce({ hook_event_name: 'SessionStart' })) as unknown;
    expect(start).toEqual({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: `DroidKit session id: ${SESSION_ID}`,
      },
    });
    const prompt = { hook_event_name: 'UserPromptSubmit' };
    expect(await announce({ ...prompt, prompt: '/dk-plan add a flag' })).toContain(SESSION_ID);
    expect(await announce({ ...prompt, prompt: 'fix the typo' })).toBe('');
    expect(await announce({ hook_event_name: 'PreToolUse' })).toBe('');
  });

  it('treats a cancelled run as user-stop-safe', async () => {
    await seed(state({ cancelled: true }));
    const result = await run(payload());
    expect(result.stdout).toBe('');
    expect((await readState()).continuation.attempts).toBe(0);
  });

  it('deduplicates replayed and concurrent Stop deliveries', async () => {
    await seed();
    const first = await run(payload());
    expect(parseOutput(first.stdout).decision).toBe('block');
    const replay = await run(payload());
    expect(replay.stdout).toBe('');
    expect((await readState()).continuation.attempts).toBe(1);

    await seed();
    const concurrent = payload({ message_id: 'concurrent-stop' });
    const results = await Promise.all([run(concurrent), run(concurrent)]);
    expect(results.filter((result) => result.stdout.length > 0)).toHaveLength(1);
    expect(results.every((result) => result.code === 0)).toBe(true);
    expect((await readState()).continuation.attempts).toBe(1);
  });

  it('keeps malformed, oversized and unrelated input as no-ops', async () => {
    await seed();
    expect((await run('{')).stdout).toBe('');
    expect((await run('not json')).stdout).toBe('');
    expect((await run(Buffer.alloc(HOOK_INPUT_LIMIT_BYTES + 1, 0x61))).stdout).toBe('');
    expect(
      (
        await run(
          payload({
            hook_event_name: 'UserPromptSubmit',
            prompt: 'hello',
          }),
        )
      ).stdout,
    ).toBe('');
    expect((await readState()).continuation.attempts).toBe(0);
  });

  it('does not mutate an invalid state file', async () => {
    await mkdir(path.dirname(statePath()), { recursive: true });
    await writeFile(statePath(), '{"schemaVersion":1,"sessionId":"wrong"}\n', 'utf8');
    expect((await run(payload())).stdout).toBe('');
    expect(await readFile(statePath(), 'utf8')).toBe('{"schemaVersion":1,"sessionId":"wrong"}\n');
  });
});
