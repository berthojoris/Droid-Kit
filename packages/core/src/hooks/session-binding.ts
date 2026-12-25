import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { runIdSchema, type RunStatus } from '../domain/index.js';

import { HOOK_STATE_DIRECTORY, hookSessionStatePath } from './runtime-state.js';
import {
  DEFAULT_CONTINUATION_COOLDOWN_MS,
  DEFAULT_MAX_CONTINUATIONS,
  HookInputError,
  hookRuntimeStateSchema,
  type HookRuntimeState,
} from './types.js';

const LOCK_ATTEMPTS = 40;
const LOCK_WAIT_MS = 25;
/** The hook holds its lock for one small write; an older directory was left by a killed process. */
const STALE_LOCK_MS = 10_000;

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code;

const withStateLock = async <T>(statePath: string, action: () => Promise<T>): Promise<T> => {
  const lockPath = `${statePath}.lock`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await mkdir(lockPath);
      break;
    } catch (error) {
      if (!hasCode(error, 'EEXIST') && !hasCode(error, 'EPERM')) throw error;
      const age = await stat(lockPath).then(
        (info) => Date.now() - info.mtimeMs,
        () => 0,
      );
      if (age > STALE_LOCK_MS) await rmdir(lockPath).catch(() => undefined);
      if (attempt >= LOCK_ATTEMPTS) {
        throw new HookInputError('invalid-input', 'the hook session state is locked');
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_MS));
    }
  }
  try {
    return await action();
  } finally {
    await rmdir(lockPath).catch(() => undefined);
  }
};

const readBinding = async (statePath: string): Promise<HookRuntimeState | undefined> => {
  let text: string;
  try {
    text = await readFile(statePath, 'utf8');
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return undefined;
    throw error;
  }
  try {
    const parsed = hookRuntimeStateSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

const writeBinding = async (statePath: string, state: HookRuntimeState): Promise<void> => {
  const temporary = `${statePath}.tmp-${randomUUID()}`;
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await rename(temporary, statePath);
  } finally {
    await rm(temporary, { force: true });
  }
};

export interface SessionProgress {
  readonly status: RunStatus;
  readonly pendingTasks: number;
  readonly cancelled: boolean;
}

/** Binds one host session to a run. The Stop hook ignores every session without a binding. */
export const bindHookSession = async (
  projectRoot: string,
  sessionId: string,
  runId: string,
  progress: SessionProgress,
): Promise<HookRuntimeState> => {
  const statePath = hookSessionStatePath(projectRoot, sessionId);
  await mkdir(path.dirname(statePath), { recursive: true });
  const state = hookRuntimeStateSchema.parse({
    schemaVersion: 1,
    sessionId,
    runId: runIdSchema.parse(runId),
    status: progress.status,
    pendingTasks: progress.pendingTasks,
    cancelled: progress.cancelled,
    continuation: {
      attempts: 0,
      maxAttempts: DEFAULT_MAX_CONTINUATIONS,
      cooldownMs: DEFAULT_CONTINUATION_COOLDOWN_MS,
    },
  });
  await withStateLock(statePath, () => writeBinding(statePath, state));
  return state;
};

/**
 * Copies run progress into every session bound to it. The continuation budget is restored only
 * when the run moved, so a session that makes no progress still stops at the cap.
 */
export const syncHookSessions = async (
  projectRoot: string,
  runId: string,
  progress: SessionProgress,
): Promise<number> => {
  const directory = path.join(projectRoot, ...HOOK_STATE_DIRECTORY.split('/'));
  let names: readonly string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return 0;
    throw error;
  }
  let updated = 0;
  for (const name of names.filter((entry) => /^[0-9a-f]{64}\.json$/.test(entry))) {
    const statePath = path.join(directory, name);
    if ((await readBinding(statePath))?.runId !== runId) continue;
    await withStateLock(statePath, async () => {
      const current = await readBinding(statePath);
      if (current?.runId !== runId) return;
      const moved =
        current.status !== progress.status || current.pendingTasks !== progress.pendingTasks;
      await writeBinding(
        statePath,
        hookRuntimeStateSchema.parse({
          ...current,
          ...progress,
          continuation: moved
            ? {
                attempts: 0,
                maxAttempts: current.continuation.maxAttempts,
                cooldownMs: current.continuation.cooldownMs,
              }
            : current.continuation,
        }),
      );
      updated += 1;
    });
  }
  return updated;
};
