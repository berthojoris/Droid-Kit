import { randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  EventJournal,
  EvidenceRegistry,
  LockHeldError,
  NodeEvidenceFs,
  NodeGitPort,
  NodeGoalStore,
  NodeJournalFs,
  NodeLockFs,
  RunCancelStore,
  SnapshotStore,
  absolutePathSchema,
  acquireRunLock,
  gitObjectIdSchema,
  goalIdSchema,
  parentSessionIdSchema,
  planCardSchema,
  redactedArgvSchema,
  runIdSchema,
  syncHookSessions,
  taskIdSchema,
  worktreeIdSchema,
  type CancelRequest,
  type EvidenceSource,
  type RunStatus,
  type WorkflowEventDraft,
} from '@droidkit/core';
import { z } from 'zod';

import { OperatorError, stateRoot } from '../operator.js';
import { parseWith } from './input.js';

const LOCK_RENEW_MS = 10_000;
const CANCEL_POLL_MS = 1_000;

const checkSchema = redactedArgvSchema;

/** Commands that decide whether work passes. They are fixed when the goal is created. */
export const checksSchema = z.strictObject({
  /** Runs once in each new worktree, for example a dependency install. */
  setup: z.array(checkSchema).max(8).default([]),
  /** Extra commands per task; a task without an entry uses `final`. */
  tasks: z.record(taskIdSchema, z.array(checkSchema).min(1).max(16)).default({}),
  final: z.array(checkSchema).min(1).max(16),
  timeoutMs: z
    .int()
    .min(1_000)
    .max(60 * 60 * 1000)
    .default(10 * 60 * 1000),
});
export type Checks = z.infer<typeof checksSchema>;

export const invariantInputSchema = z.strictObject({
  invariant: z.string().min(1).max(1000),
  source: z.string().min(1).max(1000),
});

export const executionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  runId: runIdSchema,
  goalId: goalIdSchema,
  worktreeId: worktreeIdSchema,
  path: absolutePathSchema,
  branch: z.string().min(1).max(200),
  base: gitObjectIdSchema,
  planCard: planCardSchema,
  checks: checksSchema,
  invariants: z.array(invariantInputSchema).min(1).max(64),
});
export type Execution = z.infer<typeof executionSchema>;

const ownerSchema = z.strictObject({
  schemaVersion: z.literal(1),
  sessionId: parentSessionIdSchema,
});

const exists = (file: string): Promise<boolean> =>
  access(file).then(
    () => true,
    () => false,
  );

export const runDirectory = (project: string, runId: string): string =>
  path.join(stateRoot(project), 'runs', runId);

export const writeJsonFile = async (file: string, value: unknown): Promise<void> => {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  await rename(temporary, file);
};

export const readJsonFile = async <S extends z.ZodType>(
  file: string,
  schema: S,
  label: string,
): Promise<z.infer<S> | undefined> => {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw new OperatorError('io', `${label} cannot be read`);
  }
  try {
    return parseWith(schema, JSON.parse(text), label);
  } catch {
    throw new OperatorError('state-invalid', `${label} is damaged: ${file}`);
  }
};

export const readExecution = (project: string, runId: string): Promise<Execution | undefined> =>
  readJsonFile(
    path.join(runDirectory(project, runId), 'execution.json'),
    executionSchema,
    'execution record',
  );

export const writeExecution = (project: string, execution: Execution): Promise<void> =>
  writeJsonFile(
    path.join(runDirectory(project, execution.runId), 'execution.json'),
    executionSchema.parse(execution),
  );

/** The session that started the run. Interviews and plan reviews stay bound to it on resume. */
export const readOwnerSession = async (project: string, runId: string): Promise<string> => {
  const owner = await readJsonFile(
    path.join(runDirectory(project, runId), 'owner.json'),
    ownerSchema,
    'run owner',
  );
  if (owner === undefined) throw new OperatorError('not-found', `run ${runId} was not found`);
  return owner.sessionId;
};

export const evidenceRegistry = (project: string, runId: string): EvidenceRegistry =>
  new EvidenceRegistry({
    root: runDirectory(project, runId),
    artifactRoot: project,
    fs: new NodeEvidenceFs(),
  });

export const goalStore = (project: string, runId: string): NodeGoalStore =>
  new NodeGoalStore(project, { evidence: evidenceRegistry(project, runId) });

const cancelStore = (project: string, runId: string): RunCancelStore =>
  new RunCancelStore({ runRoot: runDirectory(project, runId), runId, fs: new NodeLockFs() });

export const readCancel = async (
  project: string,
  runId: string,
): Promise<CancelRequest | undefined> => cancelStore(project, runId).read();

type DraftBody = WorkflowEventDraft extends infer D
  ? D extends { readonly type: infer T; readonly payload: infer P }
    ? { readonly type: T; readonly payload: P }
    : never
  : never;

export interface RunTransaction {
  readonly project: string;
  readonly runId: string;
  readonly directory: string;
  /** Aborts when the run is cancelled, the lock is lost or the process is interrupted. */
  readonly signal: AbortSignal;
  readonly status: () => RunStatus;
  readonly append: (event: DraftBody, actor?: 'leader' | 'worker' | 'user') => Promise<void>;
  readonly transition: (to: RunStatus, reason?: string) => Promise<void>;
  /** Current journal head; a goal pins it so evidence from another state is rejected. */
  readonly source: () => EvidenceSource;
}

/** Unfinished goal work. Before execution the user may owe an answer, so nothing is pending. */
const pendingWork = async (project: string, runId: string): Promise<number> => {
  const execution = await readExecution(project, runId);
  if (execution === undefined) return 0;
  const goal = await goalStore(project, runId).load(execution.goalId);
  if (goal.status === 'completed') return 0;
  const open = goal.tasks.filter(
    (task) => task.status !== 'completed' && task.status !== 'superseded',
  ).length;
  return Math.max(1, open);
};

const TERMINAL: ReadonlySet<RunStatus> = new Set(['completed', 'cancelled']);

/**
 * Renews on an interval. Stopping waits for a renewal in progress: it holds the lock guard, and a
 * release at that moment would fail and hide the outcome of the work.
 */
export const keepRenewed = (
  lock: { renew(): Promise<unknown> },
  intervalMs: number,
  onLost: () => void,
): (() => Promise<void>) => {
  let current: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    current = current.then(() => lock.renew()).then(() => undefined, onLost);
  }, intervalMs);
  return () => {
    clearInterval(timer);
    return current;
  };
};

const locked = async <T>(
  project: string,
  runId: string,
  action: (transaction: RunTransaction) => Promise<T>,
  options: { readonly settleCancel: boolean },
): Promise<T> => {
  const directory = runDirectory(project, runId);
  if (!(await exists(path.join(directory, 'owner.json')))) {
    throw new OperatorError('not-found', `run ${runId} was not found`);
  }
  let lock;
  try {
    lock = await acquireRunLock(directory, { runId, fs: new NodeLockFs() });
  } catch (error) {
    if (error instanceof LockHeldError) {
      throw new OperatorError('busy', 'another process is working on this run');
    }
    throw error;
  }

  const controller = new AbortController();
  const interrupt = (): void => {
    controller.abort();
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  const stopRenewal = keepRenewed(lock, LOCK_RENEW_MS, interrupt);
  const poll = setInterval(() => {
    readCancel(project, runId).then((cancel) => {
      if (cancel !== undefined) interrupt();
    }, interrupt);
  }, CANCEL_POLL_MS);

  try {
    const journal = await EventJournal.open({ root: directory, fs: new NodeJournalFs() });
    let queue: Promise<unknown> = Promise.resolve();
    const append: RunTransaction['append'] = (event, actor = 'leader') => {
      const next = queue.then(() =>
        journal.append({ runId, actor, ...event }, journal.lastRevision),
      );
      queue = next.catch(() => undefined);
      return next.then(() => undefined);
    };
    const status = (): RunStatus => journal.replay().run?.status ?? 'created';
    const publish = async (): Promise<void> => {
      await queue;
      await new SnapshotStore({ root: directory, fs: new NodeJournalFs() }).writeSnapshot(
        journal.replay(),
      );
      const current = status();
      await syncHookSessions(project, runId, {
        status: current,
        pendingTasks: TERMINAL.has(current) ? 0 : await pendingWork(project, runId),
        cancelled: current === 'cancelled',
      });
    };
    const settle = async (cancel: CancelRequest): Promise<void> => {
      if (!TERMINAL.has(status())) {
        await append({ type: 'run.cancelled', payload: { reason: cancel.reason } }, 'user');
      }
      await publish();
    };

    const earlier = await readCancel(project, runId);
    if (earlier !== undefined) {
      await settle(earlier);
      if (!options.settleCancel) {
        throw new OperatorError('cancelled', 'the run was cancelled; start a new run to continue');
      }
    } else if (status() === 'completed') {
      throw new OperatorError('blocked', 'the run is completed');
    }

    let result: T;
    try {
      result = await action({
        project,
        runId,
        directory,
        signal: controller.signal,
        status,
        append,
        transition: async (to, reason) => {
          const from = status();
          if (from === to) return;
          await append({
            type: 'run.transitioned',
            payload: { from, to, ...(reason === undefined ? {} : { reason }) },
          });
        },
        source: () => {
          const lastEventHash = journal.lastHash;
          if (lastEventHash === undefined) {
            throw new OperatorError('state-invalid', 'the run journal is empty');
          }
          return { revision: journal.lastRevision, lastEventHash };
        },
      });
    } finally {
      const cancel = await readCancel(project, runId);
      if (cancel === undefined) await publish();
      else await settle(cancel);
    }
    return result;
  } finally {
    clearInterval(poll);
    await stopRenewal();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await lock.release();
  }
};

/** Runs one mutation under the run lock, then publishes the snapshot and the hook bindings. */
export const withRun = <T>(
  project: string,
  runId: string,
  action: (transaction: RunTransaction) => Promise<T>,
): Promise<T> => locked(project, runId, action, { settleCancel: false });

/**
 * Turns a recorded stop intent into a cancelled run. Returns false when another process holds the
 * run: that process polls the intent, stops its own workers and settles the run itself.
 */
export const settleCancelledRun = async (project: string, runId: string): Promise<boolean> => {
  if (!(await exists(path.join(runDirectory(project, runId), 'owner.json')))) return false;
  try {
    await locked(project, runId, () => Promise.resolve(), { settleCancel: true });
    return true;
  } catch (error) {
    if (error instanceof OperatorError && error.code === 'busy') return false;
    throw error;
  }
};

export const createRun = async (
  project: string,
  sessionId: string,
): Promise<{ readonly runId: string; readonly sessionId: string }> => {
  const session = parseWith(parentSessionIdSchema, sessionId, 'session id');
  const repository = await new NodeGitPort().discover(project);
  const runId = randomUUID();
  const directory = runDirectory(project, runId);
  await mkdir(directory, { recursive: true });
  // The state directory ignores itself, so runtime files never look like project changes.
  await writeFile(path.join(stateRoot(project), '.gitignore'), '*\n', { flag: 'wx' }).catch(
    (error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    },
  );
  await writeJsonFile(path.join(directory, 'owner.json'), { schemaVersion: 1, sessionId: session });
  await withRun(project, runId, (run) =>
    run.append({
      type: 'run.created',
      payload: {
        projectRoot: project,
        gitCommonDir: repository.commonDir,
        worktreePath: repository.root,
        stateRoot: directory,
      },
    }),
  );
  return { runId, sessionId: session };
};
