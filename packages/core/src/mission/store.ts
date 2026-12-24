import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { opaqueIdSchema } from '../domain/index.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { isAbsoluteHostPath, realPathInside } from '../platform/paths.js';
import {
  acquireRunLock,
  canonicalJson,
  NodeLockFs,
  systemClock,
  type Clock,
  type RunLockHandle,
} from '../state/index.js';

import { MissionError } from './errors.js';
import { parseMissionInput } from './parse.js';
import {
  MISSION_MAX_INPUT_BYTES,
  missionEvidenceSchema,
  missionRecordSchema,
  missionStatusViewSchema,
  type MissionEvidence,
  type MissionInputFormat,
  type MissionRecord,
  type MissionStatus,
  type MissionStatusView,
  type MissionTask,
  type MissionTaskStatus,
} from './types.js';

const STATE_DIRECTORY = '.omd';
const MISSIONS_DIRECTORY = 'missions';
const RECORD_FILE = 'mission.json';
const EVIDENCE_DIRECTORY = 'evidence';

const createInputSchema = z.strictObject({
  name: z.string().min(1).max(256),
  text: z.string().min(1).max(MISSION_MAX_INPUT_BYTES),
  format: z.enum(['json', 'markdown']),
  approvedBy: z
    .string()
    .min(1)
    .max(128)
    .refine((value) => value.trim().length > 0, 'approvedBy must not be blank')
    .optional(),
});

export interface MissionCreateInput {
  readonly name: string;
  readonly text: string;
  readonly format: MissionInputFormat;
  readonly approvedBy?: string;
}

export interface NodeMissionStoreOptions {
  readonly clock?: Clock;
  readonly newMissionId?: () => string;
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The run-lock schema requires a UUID; mission ids are stable opaque ids, so derive one. */
const missionLockId = (missionId: string): string => {
  const hex = createHash('sha256').update(missionId).digest('hex').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

export interface MissionLockOptions {
  readonly clock?: Clock;
  readonly ttlMs?: number;
}

const stateInvalid = (message: string, cause?: unknown): MissionError =>
  new MissionError('state-invalid', message, cause);

const notFound = (missionId: string): MissionError =>
  new MissionError('not-found', `mission ${missionId} was not found`);

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const value = error.code;
    if (typeof value === 'string') return value;
  }
  return undefined;
};

const isMissing = (error: unknown): boolean => errorCode(error) === 'ENOENT';

const assertDirectory = async (projectRoot: string, directory: string): Promise<string> => {
  let stats;
  try {
    stats = await lstat(directory);
  } catch (error) {
    if (isMissing(error)) throw notFound(path.basename(directory));
    throw new MissionError('io', 'mission state directory cannot be inspected');
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw stateInvalid('mission state path is not a real directory');
  }
  try {
    const real = await realpath(directory);
    await realPathInside(projectRoot, real);
    return real;
  } catch {
    throw stateInvalid('mission state path resolves outside the project');
  }
};

const ensureDirectory = async (projectRoot: string, directory: string): Promise<string> => {
  try {
    return await assertDirectory(projectRoot, directory);
  } catch (error) {
    if (!(error instanceof MissionError) || error.code !== 'not-found') throw error;
  }
  try {
    await mkdir(directory);
  } catch (error) {
    if (!isMissing(error)) {
      if (errorCode(error) === 'EEXIST') return assertDirectory(projectRoot, directory);
      throw new MissionError('io', 'mission state directory cannot be created');
    }
  }
  return assertDirectory(projectRoot, directory);
};

const assertRecordFile = async (file: string): Promise<void> => {
  let stats;
  try {
    stats = await lstat(file);
  } catch (error) {
    if (isMissing(error)) throw stateInvalid('mission record is missing');
    throw new MissionError('io', 'mission record cannot be inspected');
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw stateInvalid('mission record is not a regular file');
  }
};

const assertPlanMatches = (
  record: MissionRecord,
  parsedTitle: string,
  parsedTasks: readonly { id: string; title: string; prompt: string }[],
): void => {
  if (
    record.title !== parsedTitle ||
    record.tasks.length !== parsedTasks.length ||
    record.tasks.some((task, index) => {
      const expected = parsedTasks[index];
      return (
        expected === undefined ||
        task.id !== expected.id ||
        task.title !== expected.title ||
        task.prompt !== expected.prompt
      );
    })
  ) {
    throw stateInvalid('mission record does not match its saved input');
  }
};

const missionCounts = (tasks: readonly MissionTask[]): MissionStatusView['counts'] => {
  const counts: MissionStatusView['counts'] = {
    pending: 0,
    running: 0,
    completed: 0,
    failed: 0,
    blocked: 0,
    skipped: 0,
  };
  for (const task of tasks) counts[task.status] += 1;
  return counts;
};

export const missionStatusView = (record: MissionRecord): MissionStatusView => {
  const view: Omit<MissionStatusView, 'schemaVersion'> = {
    missionId: record.missionId,
    title: record.title,
    status: record.status,
    revision: record.revision,
    approved: record.approvedAt !== undefined,
    inputSha256: record.input.sha256,
    inputFormat: record.input.format,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.activeTaskId === undefined ? {} : { activeTaskId: record.activeTaskId }),
    ...(record.lastError === undefined ? {} : { lastError: record.lastError }),
    counts: missionCounts(record.tasks),
    tasks: record.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      attempts: task.attempts,
      ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
      ...(task.endedAt === undefined ? {} : { endedAt: task.endedAt }),
      ...(task.exitCode === undefined ? {} : { exitCode: task.exitCode }),
      ...(task.summary === undefined ? {} : { summary: task.summary }),
    })),
  };
  return missionStatusViewSchema.parse({ schemaVersion: 1, ...view });
};

export class NodeMissionStore {
  readonly projectRoot: string;
  private readonly clock: Clock;
  private readonly newMissionId: () => string;

  constructor(projectRoot: string, options: NodeMissionStoreOptions = {}) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new MissionError('invalid-input', 'project path must be absolute');
    }
    this.projectRoot = projectRoot;
    this.clock = options.clock ?? systemClock;
    this.newMissionId = options.newMissionId ?? ((): string => `m-${randomUUID()}`);
  }

  private missionsRoot(): string {
    return path.join(this.projectRoot, STATE_DIRECTORY, MISSIONS_DIRECTORY);
  }

  private async missionDirectory(missionId: string): Promise<string> {
    const parsed = opaqueIdSchema.safeParse(missionId);
    if (!parsed.success) throw new MissionError('invalid-input', 'mission id is invalid');
    return assertDirectory(this.projectRoot, path.join(this.missionsRoot(), parsed.data));
  }

  private async loadDirectory(missionId: string): Promise<string> {
    try {
      return await this.missionDirectory(missionId);
    } catch (error) {
      if (error instanceof MissionError && error.code === 'not-found') throw notFound(missionId);
      throw error;
    }
  }

  async create(input: MissionCreateInput): Promise<MissionRecord> {
    const parsedInput = createInputSchema.safeParse(input);
    if (!parsedInput.success) {
      throw new MissionError('invalid-input', 'mission create input is invalid');
    }
    const plan = parseMissionInput(parsedInput.data.format, parsedInput.data.text);
    const root = await ensureDirectory(
      this.projectRoot,
      path.join(this.projectRoot, STATE_DIRECTORY),
    );
    const missions = await ensureDirectory(root, this.missionsRoot());

    let missionId = this.newMissionId();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const valid = opaqueIdSchema.safeParse(missionId);
      if (!valid.success)
        throw new MissionError('invalid-input', 'generated mission id is invalid');
      const directory = path.join(missions, missionId);
      try {
        await lstat(directory);
        missionId = this.newMissionId();
      } catch (error) {
        if (!isMissing(error)) throw new MissionError('io', 'mission directory cannot be checked');
        break;
      }
    }
    const valid = opaqueIdSchema.safeParse(missionId);
    if (!valid.success) throw new MissionError('invalid-input', 'generated mission id is invalid');
    const directory = path.join(missions, missionId);
    try {
      await mkdir(directory);
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        throw new MissionError('state-invalid', 'mission directory already exists');
      }
      throw new MissionError('io', 'mission directory cannot be created');
    }

    const at = this.clock.now().toISOString();
    const tasks = plan.tasks.map((task) => ({
      ...task,
      status: 'pending' as const,
      attempts: 0,
    }));
    const record = missionRecordSchema.parse({
      schemaVersion: 1,
      missionId,
      title: plan.title,
      projectRoot: this.projectRoot,
      input: {
        name: parsedInput.data.name,
        format: parsedInput.data.format,
        sha256: sha256(parsedInput.data.text),
        text: parsedInput.data.text,
      },
      tasks,
      status: 'planned',
      createdAt: at,
      updatedAt: at,
      revision: 1,
      ...(parsedInput.data.approvedBy === undefined
        ? {}
        : { approvedAt: at, approvedBy: parsedInput.data.approvedBy.trim() }),
    });
    await writeFileAtomic(path.join(directory, RECORD_FILE), `${canonicalJson(record)}\n`);
    return record;
  }

  async load(missionId: string): Promise<MissionRecord> {
    const directory = await this.loadDirectory(missionId);
    const recordPath = path.join(directory, RECORD_FILE);
    await assertRecordFile(recordPath);
    let text: string;
    try {
      text = await readFile(recordPath, 'utf8');
    } catch {
      throw new MissionError('io', 'mission record cannot be read');
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw stateInvalid('mission record is not valid JSON');
    }
    const record = missionRecordSchema.safeParse(raw);
    if (!record.success) throw stateInvalid('mission record does not match its schema');
    if (record.data.missionId !== missionId)
      throw stateInvalid('mission record contains another id');
    if (record.data.projectRoot !== this.projectRoot) {
      throw stateInvalid('mission record belongs to another project');
    }
    if (sha256(record.data.input.text) !== record.data.input.sha256) {
      throw stateInvalid('mission input fingerprint does not match its saved input');
    }
    let plan;
    try {
      plan = parseMissionInput(record.data.input.format, record.data.input.text);
    } catch {
      throw stateInvalid('mission input cannot be parsed from the saved state');
    }
    assertPlanMatches(record.data, plan.title, plan.tasks);
    if (missionStatusView(record.data).counts.running > 1) {
      throw stateInvalid('mission cannot have more than one running task');
    }
    return record.data;
  }

  async listIds(): Promise<readonly string[]> {
    let root: string;
    try {
      root = this.missionsRoot();
      const stats = await lstat(root);
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        throw stateInvalid('missions directory is not a real directory');
      }
    } catch (error) {
      if (isMissing(error)) return [];
      if (error instanceof MissionError) throw error;
      throw new MissionError('io', 'missions directory cannot be inspected');
    }
    try {
      const entries = await readdir(root, { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
        .map((entry) => entry.name)
        .filter((name) => opaqueIdSchema.safeParse(name).success)
        .sort();
    } catch {
      throw new MissionError('io', 'missions directory cannot be read');
    }
  }

  private async update(
    missionId: string,
    expectedRevision: number,
    updater: (record: MissionRecord) => MissionRecord,
  ): Promise<MissionRecord> {
    const current = await this.load(missionId);
    if (current.revision !== expectedRevision) {
      throw stateInvalid('mission revision changed while updating');
    }
    const directory = await this.loadDirectory(missionId);
    const next = missionRecordSchema.parse({
      ...updater(current),
      revision: current.revision + 1,
      updatedAt: this.clock.now().toISOString(),
    });
    if (missionStatusView(next).counts.running > 1) {
      throw stateInvalid('mission cannot have more than one running task');
    }
    await writeFileAtomic(path.join(directory, RECORD_FILE), `${canonicalJson(next)}\n`);
    return next;
  }

  private async withLock<T>(missionId: string, operation: () => Promise<T>): Promise<T> {
    const lock = await this.acquireLock(missionId);
    try {
      return await operation();
    } finally {
      await lock.release().catch(() => undefined);
    }
  }

  async approve(missionId: string, approvedBy: string): Promise<MissionRecord> {
    return this.withLock(missionId, async () => {
      const current = await this.load(missionId);
      if (current.approvedAt !== undefined) return current;
      if (current.status !== 'planned') {
        throw new MissionError('blocked', 'mission is not in a planned state');
      }
      const approver = approvedBy.trim();
      if (approver.length === 0 || approver.length > 128) {
        throw new MissionError('invalid-input', 'mission approver is invalid');
      }
      return this.update(missionId, current.revision, (record) => ({
        ...record,
        approvedAt: this.clock.now().toISOString(),
        approvedBy: approver,
      }));
    });
  }

  async mark(missionId: string, taskId: string, status: MissionTaskStatus): Promise<MissionRecord> {
    if (!['completed', 'failed', 'blocked', 'skipped'].includes(status)) {
      throw new MissionError('invalid-input', 'mission task status is not markable');
    }
    return this.withLock(missionId, async () => {
      const current = await this.load(missionId);
      const task = current.tasks.find((candidate) => candidate.id === taskId);
      if (task === undefined) throw new MissionError('not-found', 'mission task was not found');
      if (task.status === 'completed' && status !== 'completed') {
        throw new MissionError('blocked', 'a completed mission task cannot be changed');
      }
      if (task.status === 'running') {
        throw new MissionError('blocked', 'a running mission task cannot be marked');
      }
      if (
        current.tasks.some((candidate) => candidate.id !== taskId && candidate.status === 'running')
      ) {
        throw new MissionError('blocked', 'another mission task is still running');
      }

      const nextTasks = current.tasks.map((candidate) =>
        candidate.id === taskId
          ? status === 'completed' && candidate.status === 'completed'
            ? candidate
            : { ...candidate, status, endedAt: this.clock.now().toISOString() }
          : candidate,
      );
      const terminal = nextTasks.every(
        (candidate) => candidate.status === 'completed' || candidate.status === 'skipped',
      );
      const missionStatus: MissionStatus = terminal
        ? 'completed'
        : nextTasks.some((candidate) => candidate.status === 'failed')
          ? 'failed'
          : nextTasks.some((candidate) => candidate.status === 'blocked')
            ? 'blocked'
            : current.status === 'cancelled'
              ? 'cancelled'
              : 'planned';
      const lastError: MissionRecord['lastError'] =
        missionStatus === 'failed' ? 'failed' : missionStatus === 'blocked' ? 'blocked' : undefined;
      return this.update(missionId, current.revision, (record) => {
        const base = { ...record };
        delete base.lastError;
        delete base.activeTaskId;
        return {
          ...base,
          status: missionStatus,
          ...(lastError === undefined ? {} : { lastError }),
          tasks: nextTasks,
        };
      });
    });
  }

  async rerun(missionId: string, taskId: string): Promise<MissionRecord> {
    return this.withLock(missionId, async () => {
      const current = await this.load(missionId);
      const task = current.tasks.find((candidate) => candidate.id === taskId);
      if (task === undefined) throw new MissionError('not-found', 'mission task was not found');
      if (task.status === 'running') {
        throw new MissionError('blocked', 'a running mission task cannot be rerun');
      }
      if (task.status === 'completed') {
        throw new MissionError('blocked', 'a completed mission task cannot be rerun');
      }
      if (task.status !== 'failed' && task.status !== 'blocked' && task.status !== 'skipped') {
        throw new MissionError('blocked', 'mission task is not in a rerunnable state');
      }
      return this.update(missionId, current.revision, (record) => {
        const base = { ...record };
        delete base.lastError;
        delete base.activeTaskId;
        return {
          ...base,
          status: 'planned',
          tasks: record.tasks.map((candidate) =>
            candidate.id === taskId
              ? {
                  id: candidate.id,
                  title: candidate.title,
                  prompt: candidate.prompt,
                  status: 'pending',
                  attempts: candidate.attempts,
                }
              : candidate,
          ),
        };
      });
    });
  }

  async writeEvidence(
    missionId: string,
    taskId: string,
    attempt: number,
    evidence: MissionEvidence,
  ): Promise<string> {
    const parsed = missionEvidenceSchema.safeParse(evidence);
    if (!parsed.success) throw new MissionError('invalid-input', 'mission evidence is invalid');
    if (parsed.data.missionId !== missionId || parsed.data.taskId !== taskId) {
      throw new MissionError('invalid-input', 'mission evidence is bound to another target');
    }
    if (parsed.data.attempt !== attempt) {
      throw new MissionError('invalid-input', 'mission evidence attempt does not match its path');
    }
    const directory = await this.loadDirectory(missionId);
    const evidenceDirectory = await ensureDirectory(
      directory,
      path.join(directory, EVIDENCE_DIRECTORY),
    );
    const file = `${taskId.replaceAll(/[^A-Za-z0-9_-]/gu, '_')}-${String(attempt)}.json`;
    const target = path.join(evidenceDirectory, file);
    await realPathInside(directory, path.dirname(target));
    await writeFileAtomic(target, `${canonicalJson(parsed.data)}\n`);
    return path.posix.join(EVIDENCE_DIRECTORY, file);
  }

  status(missionId: string): Promise<MissionStatusView> {
    return this.load(missionId).then((record) => missionStatusView(record));
  }

  /** Existing mission directory, without creating state as a read side effect. */
  directory(missionId: string): Promise<string> {
    return this.loadDirectory(missionId);
  }

  /** Single-writer claim for a mission mutation. Callers must release it in a finally block. */
  async acquireLock(missionId: string, options: MissionLockOptions = {}): Promise<RunLockHandle> {
    const directory = await this.loadDirectory(missionId);
    try {
      return await acquireRunLock(directory, {
        runId: missionLockId(missionId),
        fs: new NodeLockFs(),
        ttlMs: options.ttlMs ?? 15 * 60_000,
        clock: options.clock ?? this.clock,
      });
    } catch (error) {
      const code = errorCode(error);
      if (code === 'lock-held' || code === 'lock-contended') {
        throw new MissionError('busy', 'mission is already running in another process');
      }
      throw stateInvalid('mission lock cannot be acquired', error);
    }
  }

  /**
   * Internal runner transition. The caller must hold the mission lock and pass the revision it
   * read; a concurrent writer is rejected rather than overwritten.
   */
  transition(
    missionId: string,
    expectedRevision: number,
    updater: (record: MissionRecord) => MissionRecord,
  ): Promise<MissionRecord> {
    return this.update(missionId, expectedRevision, updater);
  }
}
