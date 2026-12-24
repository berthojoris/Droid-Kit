import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import { hostname as operatingSystemHostname } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { z } from 'zod';

import {
  SCHEMA_VERSION,
  agentIdSchema,
  positiveIntSchema,
  runIdSchema,
  taskLeaseSchema,
  utcTimestampSchema,
  type Task,
  type TaskLease,
} from '../domain/index.js';

import { systemClock, type Clock } from './clock.js';
import type { DirectorySyncOutcome } from './fs-port.js';
import { NodeJournalFs } from './node-fs.js';

export const RUN_LOCK_FILE_NAME = 'run.lock';
export const RUN_LOCK_GUARD_FILE_NAME = 'run.lock.guard';
export const DEFAULT_LOCK_TTL_MS = 30_000;

const MAX_LOCK_TTL_MS = 24 * 60 * 60 * 1000;
const CREATE_ATTEMPTS = 8;
const GUARD_TTL_MS = 10_000;
const GUARD_ATTEMPTS = 4;

const noop = (): void => undefined;

/** Guards held by this process; lets a failed cleanup be recovered without touching a live peer. */
const activeGuards = new Set<string>();

const hasControlCharacters = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

/**
 * Single-writer claim for one run. The fencing token grows across stale takeovers, so a writer
 * that lost its claim cannot make a lower token win within one claim chain. A clean release
 * removes the file, so a later acquisition starts a new chain.
 */
export const lockHostnameSchema = z
  .string()
  .min(1)
  .max(253)
  .refine((value) => !hasControlCharacters(value), 'hostname must not contain control characters');

export const lockTtlSchema = positiveIntSchema.max(MAX_LOCK_TTL_MS);

export const lockRecordSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    runId: runIdSchema,
    ownerId: z.uuid(),
    fencingToken: positiveIntSchema,
    hostname: lockHostnameSchema,
    pid: positiveIntSchema,
    processStartedAt: utcTimestampSchema.nullable(),
    acquiredAt: utcTimestampSchema,
    heartbeatAt: utcTimestampSchema,
    expiresAt: utcTimestampSchema,
  })
  .refine((record) => Date.parse(record.heartbeatAt) >= Date.parse(record.acquiredAt), {
    error: 'heartbeatAt must not precede acquiredAt',
    path: ['heartbeatAt'],
  })
  .refine((record) => Date.parse(record.expiresAt) > Date.parse(record.heartbeatAt), {
    error: 'expiresAt must be after heartbeatAt',
    path: ['expiresAt'],
  });
export type LockRecord = z.infer<typeof lockRecordSchema>;

const lockGuardSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    ownerId: z.uuid(),
    hostname: lockHostnameSchema,
    pid: positiveIntSchema,
    processStartedAt: utcTimestampSchema.nullable(),
    createdAt: utcTimestampSchema,
    expiresAt: utcTimestampSchema,
  })
  .refine((record) => Date.parse(record.expiresAt) > Date.parse(record.createdAt), {
    error: 'guard expiresAt must be after createdAt',
    path: ['expiresAt'],
  });
type LockGuardRecord = z.infer<typeof lockGuardSchema>;

export type LockErrorCode =
  | 'invalid-input'
  | 'lease-invalid'
  | 'lock-contended'
  | 'lock-corrupt'
  | 'lock-held'
  | 'lock-lost'
  | 'io';

/** Base error for the lock layer; messages never carry the lock file contents. */
export class LockError extends Error {
  readonly code: LockErrorCode;
  readonly path: string | undefined;

  constructor(code: LockErrorCode, message: string, path?: string) {
    super(message);
    this.name = 'LockError';
    this.code = code;
    this.path = path;
  }
}

/** Metadata safe to surface: no lock payload, only the holder's identity and claim window. */
export interface LockOwnerSummary {
  readonly ownerId: string;
  readonly hostname: string;
  readonly pid: number;
  readonly fencingToken: number;
  readonly acquiredAt: string;
  readonly expiresAt: string;
}

export type LockHeldReason = 'unexpired' | 'live-owner' | 'unverified-owner' | 'foreign-host';

const HELD_REASON_TEXT: Record<LockHeldReason, string> = {
  unexpired: 'the lease has not expired',
  'live-owner': 'the owning process is still running',
  'unverified-owner': 'the owning process cannot be verified',
  'foreign-host': 'it was written on a host this process cannot probe',
};

export class LockHeldError extends LockError {
  readonly owner: LockOwnerSummary;
  readonly reason: LockHeldReason;

  constructor(path: string, owner: LockOwnerSummary, reason: LockHeldReason) {
    super(
      'lock-held',
      `${path}: run lock is held by owner ${owner.ownerId} on "${owner.hostname}" (pid ${String(owner.pid)}, fencing token ${String(owner.fencingToken)}, expires ${owner.expiresAt}): ${HELD_REASON_TEXT[reason]}`,
      path,
    );
    this.name = 'LockHeldError';
    this.owner = owner;
    this.reason = reason;
  }
}

export type LockCorruptionReason = 'not-json' | 'schema-version' | 'schema' | 'not-a-file';

export class LockCorruptError extends LockError {
  readonly reason: LockCorruptionReason;

  constructor(path: string, reason: LockCorruptionReason) {
    super(
      'lock-corrupt',
      `${path}: the lock record is unreadable (${reason}); it was left in place for manual recovery`,
      path,
    );
    this.name = 'LockCorruptError';
    this.reason = reason;
  }
}

export type LockLostReason = 'missing' | 'replaced' | 'expired' | 'released' | 'corrupt';

export class LockLostError extends LockError {
  readonly reason: LockLostReason;
  readonly fencingToken: number | undefined;

  constructor(path: string, reason: LockLostReason, fencingToken?: number) {
    super('lock-lost', `${path}: this handle no longer owns the run lock (${reason})`, path);
    this.name = 'LockLostError';
    this.reason = reason;
    this.fencingToken = fencingToken;
  }
}

export type LeaseFailureReason = 'missing' | 'expired' | 'owner' | 'fencing-token';

const LEASE_FAILURE_TEXT: Record<LeaseFailureReason, string> = {
  missing: 'no lease is held',
  expired: 'the lease has expired',
  owner: 'a different owner holds it',
  'fencing-token': 'the fencing token is stale',
};

export class LeaseError extends LockError {
  readonly taskId: string;
  readonly reason: LeaseFailureReason;

  constructor(taskId: string, reason: LeaseFailureReason) {
    super('lease-invalid', `task "${taskId}" lease is not usable: ${LEASE_FAILURE_TEXT[reason]}`);
    this.name = 'LeaseError';
    this.taskId = taskId;
    this.reason = reason;
  }
}

export class LockIoError extends LockError {
  constructor(path: string, action: string, cause: unknown) {
    super('io', `${path}: ${action} failed`, path);
    this.name = 'LockIoError';
    this.cause = cause;
  }
}

export type LockFileKind = 'file' | 'directory' | 'other';

export interface LockFileStat {
  readonly size: number;
  readonly kind: LockFileKind;
}

/**
 * Filesystem surface the run lock needs. Both write methods flush before they resolve, so a
 * resolved promise means the bytes reached stable storage.
 */
export interface LockFs {
  mkdir(directory: string): Promise<void>;
  /** `undefined` when the path is missing. */
  readFile(path: string): Promise<string | undefined>;
  /**
   * Opens `path` with `wx`, writes `contents`, fsyncs and closes it. A concurrent reader may see
   * the reserved name before the payload lands and must fail closed; a failed create removes the
   * file it just created and never touches an existing one. Rejects with `EEXIST` when the path
   * already exists.
   */
  createExclusive(path: string, contents: string): Promise<void>;
  /** Truncating write of a temporary file; fsyncs before resolving. */
  writeFile(path: string, contents: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** `false` when the path was already gone, so a repeated release is not an error. */
  unlink(path: string): Promise<boolean>;
  stat(path: string): Promise<LockFileStat | undefined>;
  syncDirectory(directory: string): Promise<DirectorySyncOutcome>;
}

const readErrorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null) return undefined;
  if (!('code' in error)) return undefined;
  const { code } = error;
  return typeof code === 'string' ? code : undefined;
};

const isErrorCode = (error: unknown, expected: string): boolean =>
  readErrorCode(error) === expected;

/** Windows refuses an fsync on a directory; the journal adapter already classifies that case. */
const NODE_DIRECTORY_SYNC = new NodeJournalFs();

export class NodeLockFs implements LockFs {
  async mkdir(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true });
  }

  async readFile(path: string): Promise<string | undefined> {
    try {
      return await readFile(path, 'utf8');
    } catch (error) {
      if (readErrorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  async createExclusive(path: string, contents: string): Promise<void> {
    const handle = await open(path, 'wx');
    try {
      await handle.writeFile(contents, 'utf8');
      await handle.sync();
      await handle.close();
    } catch (error) {
      await handle.close().catch(noop);
      await unlink(path).catch(noop);
      throw error;
    }
  }

  async writeFile(path: string, contents: string): Promise<void> {
    const handle = await open(path, 'w');
    try {
      await handle.writeFile(contents, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async rename(from: string, to: string): Promise<void> {
    await rename(from, to);
  }

  async unlink(path: string): Promise<boolean> {
    try {
      await unlink(path);
      return true;
    } catch (error) {
      if (readErrorCode(error) === 'ENOENT') return false;
      throw error;
    }
  }

  async stat(path: string): Promise<LockFileStat | undefined> {
    try {
      const info = await stat(path);
      return {
        size: info.size,
        kind: info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other',
      };
    } catch (error) {
      if (readErrorCode(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  async syncDirectory(directory: string): Promise<DirectorySyncOutcome> {
    const outcome = await NODE_DIRECTORY_SYNC.syncDirectory(directory);
    return outcome;
  }
}

/**
 * Liveness of a recorded owner. `alive` carries the start instant the platform observed, or
 * `null` when it cannot read one; the caller refuses to steal a lock it cannot verify.
 */
export type ProcessProbeResult =
  | { readonly state: 'alive'; readonly startedAt: string | null }
  | { readonly state: 'dead' }
  | { readonly state: 'unknown' };

export type ProcessProbe = (
  pid: number,
  recordedStartedAt: string | null,
) => Promise<ProcessProbeResult>;

const probeAlive = (startedAt: string | null): Promise<ProcessProbeResult> =>
  Promise.resolve({ state: 'alive', startedAt });

const probeUnavailable = (state: 'dead' | 'unknown'): Promise<ProcessProbeResult> =>
  Promise.resolve({ state });

/**
 * Existence check without spawning anything: signal 0 never reaches the target process. Node
 * cannot read a process start instant portably, so the probe reports `null` and callers fail
 * closed instead of guessing.
 */
export const nodeProcessProbe: ProcessProbe = (pid) => {
  try {
    process.kill(pid, 0);
    return probeAlive(null);
  } catch (error) {
    const code = readErrorCode(error);
    if (code === 'ESRCH') return probeUnavailable('dead');
    if (code === 'EPERM') return probeAlive(null);
    return probeUnavailable('unknown');
  }
};

export interface AcquireRunLockOptions {
  readonly runId: string;
  readonly fs: LockFs;
  /** Heartbeat window; the lock is stale once it lapses. Defaults to 30 seconds. */
  readonly ttlMs?: number;
  readonly clock?: Clock;
  /** Defaults to a fresh UUID per acquisition so two claims are never indistinguishable. */
  readonly ownerId?: string;
  readonly hostname?: string;
  readonly pid?: number;
  readonly processStartedAt?: string | null;
  readonly probe?: ProcessProbe;
  readonly newTempId?: () => string;
}

export type LockReleaseFailureReason = 'absent' | 'not-owner' | 'corrupt';

export type LockReleaseOutcome =
  | { readonly released: true }
  | { readonly released: false; readonly reason: LockReleaseFailureReason };

export interface RunLockHandle {
  readonly path: string;
  readonly record: LockRecord;
  renew(ttlMs?: number): Promise<LockRecord>;
  release(): Promise<LockReleaseOutcome>;
}

interface ResolvedLockOptions {
  readonly root: string;
  readonly path: string;
  readonly guardPath: string;
  readonly runId: string;
  readonly ownerId: string;
  readonly hostname: string;
  readonly pid: number;
  readonly processStartedAt: string | null;
  readonly ttlMs: number;
  readonly probe: ProcessProbe;
  readonly fs: LockFs;
  readonly clock: Clock;
  readonly newTempId: () => string;
}

/** Issue paths and codes only: validation messages can echo caller payload values. */
const describeIssues = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(', ');

const invalidInput = (message: string, path?: string): LockError =>
  new LockError('invalid-input', message, path);

const parseOrInvalid = <T>(
  schema: z.ZodType<T>,
  value: unknown,
  message: string,
  path?: string,
): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw invalidInput(`${message} (${describeIssues(parsed.error.issues)})`, path);
  }
  return parsed.data;
};

const resolveLockOptions = (root: string, options: AcquireRunLockOptions): ResolvedLockOptions => {
  if (!isAbsolute(root)) {
    throw invalidInput(`run lock root must be an absolute path, received "${root}"`, root);
  }
  const resolvedRoot = resolve(root);
  const path = join(resolvedRoot, RUN_LOCK_FILE_NAME);
  return {
    root: resolvedRoot,
    path,
    guardPath: join(resolvedRoot, RUN_LOCK_GUARD_FILE_NAME),
    runId: parseOrInvalid(
      runIdSchema,
      options.runId,
      'run lock needs a run id that is a UUID',
      path,
    ),
    ownerId: parseOrInvalid(
      z.uuid(),
      options.ownerId ?? randomUUID(),
      'run lock owner id must be a UUID',
      path,
    ),
    hostname: parseOrInvalid(
      lockHostnameSchema,
      options.hostname ?? operatingSystemHostname(),
      'run lock hostname is not usable',
      path,
    ),
    pid: parseOrInvalid(
      positiveIntSchema,
      options.pid ?? process.pid,
      'run lock pid must be a positive integer',
      path,
    ),
    // An approximate start instant would look like PID reuse to a real probe and let a live
    // lock be stolen, so the default records nothing and leaves the probe to fail closed.
    processStartedAt: parseOrInvalid(
      utcTimestampSchema.nullable(),
      options.processStartedAt ?? null,
      'run lock processStartedAt must be a UTC instant or null',
      path,
    ),
    ttlMs: parseOrInvalid(
      lockTtlSchema,
      options.ttlMs ?? DEFAULT_LOCK_TTL_MS,
      'run lock ttlMs must be a positive integer of at most one day',
      path,
    ),
    probe: options.probe ?? nodeProcessProbe,
    fs: options.fs,
    clock: options.clock ?? systemClock,
    newTempId: options.newTempId ?? randomUUID,
  };
};

const serializeLockRecord = (record: LockRecord): string => `${JSON.stringify(record, null, 2)}\n`;

const parseLockRecord = (path: string, text: string): LockRecord => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new LockCorruptError(path, 'not-json');
  }
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'schemaVersion' in raw &&
    raw.schemaVersion !== SCHEMA_VERSION
  ) {
    throw new LockCorruptError(path, 'schema-version');
  }
  const parsed = lockRecordSchema.safeParse(raw);
  if (!parsed.success) throw new LockCorruptError(path, 'schema');
  return parsed.data;
};

const summarizeOwner = (record: LockRecord): LockOwnerSummary => ({
  ownerId: record.ownerId,
  hostname: record.hostname,
  pid: record.pid,
  fencingToken: record.fencingToken,
  acquiredAt: record.acquiredAt,
  expiresAt: record.expiresAt,
});

const buildLockRecord = (
  resolved: ResolvedLockOptions,
  fencingToken: number,
  at: Date,
  ttlMs: number,
): LockRecord => {
  const millis = at.getTime();
  if (!Number.isFinite(millis)) {
    throw invalidInput('run lock clock returned an invalid instant', resolved.path);
  }
  const acquiredAt = at.toISOString();
  return parseOrInvalid(
    lockRecordSchema,
    {
      schemaVersion: SCHEMA_VERSION,
      runId: resolved.runId,
      ownerId: resolved.ownerId,
      fencingToken,
      hostname: resolved.hostname,
      pid: resolved.pid,
      processStartedAt: resolved.processStartedAt,
      acquiredAt,
      heartbeatAt: acquiredAt,
      expiresAt: new Date(millis + ttlMs).toISOString(),
    },
    'run lock record does not match the schema',
    resolved.path,
  );
};

const readExistingRecord = async (
  resolved: ResolvedLockOptions,
): Promise<LockRecord | undefined> => {
  let info: LockFileStat | undefined;
  try {
    info = await resolved.fs.stat(resolved.path);
  } catch (error) {
    throw new LockIoError(resolved.path, 'inspect the run lock', error);
  }
  if (info === undefined) return undefined;
  if (info.kind !== 'file') throw new LockCorruptError(resolved.path, 'not-a-file');

  let text: string | undefined;
  try {
    text = await resolved.fs.readFile(resolved.path);
  } catch (error) {
    throw new LockIoError(resolved.path, 'read the run lock', error);
  }
  if (text === undefined) return undefined;
  return parseLockRecord(resolved.path, text);
};

/** The exclusive create is the only place a token is issued, so a token is never shared. */
const tryCreateRecord = async (
  resolved: ResolvedLockOptions,
  record: LockRecord,
): Promise<boolean> => {
  try {
    await resolved.fs.createExclusive(resolved.path, serializeLockRecord(record));
    return true;
  } catch (error) {
    if (isErrorCode(error, 'EEXIST')) return false;
    throw new LockIoError(resolved.path, 'create the run lock', error);
  }
};

const normalizeHostname = (value: string): string => value.trim().toLowerCase();

type ExistingLockVerdict =
  { readonly kind: 'steal' } | { readonly kind: 'held'; readonly reason: LockHeldReason };

/**
 * Decides whether an expired claim may be taken over. Everything that cannot be proven to be a
 * dead owner is treated as held: taking a live lock would allow two writers with the same token.
 */
const classifyExistingLock = async (
  record: LockRecord,
  resolved: ResolvedLockOptions,
  now: Date,
): Promise<ExistingLockVerdict> => {
  if (Date.parse(record.expiresAt) > now.getTime()) return { kind: 'held', reason: 'unexpired' };
  if (normalizeHostname(record.hostname) !== normalizeHostname(resolved.hostname)) {
    return { kind: 'held', reason: 'foreign-host' };
  }

  let probe: ProcessProbeResult;
  try {
    probe = await resolved.probe(record.pid, record.processStartedAt);
  } catch {
    return { kind: 'held', reason: 'unverified-owner' };
  }
  if (probe.state === 'dead') return { kind: 'steal' };
  if (probe.state === 'unknown') return { kind: 'held', reason: 'unverified-owner' };
  if (record.processStartedAt === null || probe.startedAt === null) {
    return { kind: 'held', reason: 'unverified-owner' };
  }

  const recorded = Date.parse(record.processStartedAt);
  const observed = Date.parse(probe.startedAt);
  if (!Number.isFinite(recorded) || !Number.isFinite(observed)) {
    return { kind: 'held', reason: 'unverified-owner' };
  }
  // A live pid whose start instant differs belongs to a different process: the recorded owner is
  // gone and its pid was reused, so the stale claim may be taken over.
  return recorded === observed ? { kind: 'held', reason: 'live-owner' } : { kind: 'steal' };
};

/**
 * Serialises renewal, release and stale takeover. The guard is itself a short-lived exclusive
 * file, so a crash cannot permanently block the lock without an operator-visible artifact. All
 * cooperating writers take it before they replace or delete the claim, which removes the
 * read-classify-replace race where two stealers could both mint the same token.
 */
const parseGuardRecord = (path: string, text: string): LockGuardRecord => {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new LockError(
      'lock-corrupt',
      `${path}: the lock guard is unreadable; remove it only after confirming no writer is active`,
      path,
    );
  }
  const parsed = lockGuardSchema.safeParse(raw);
  if (!parsed.success) {
    throw new LockError(
      'lock-corrupt',
      `${path}: the lock guard is unreadable; remove it only after confirming no writer is active`,
      path,
    );
  }
  return parsed.data;
};

const buildGuardRecord = (resolved: ResolvedLockOptions, at: Date): LockGuardRecord => {
  const millis = at.getTime();
  if (!Number.isFinite(millis)) {
    throw invalidInput('run lock clock returned an invalid instant', resolved.guardPath);
  }
  return parseOrInvalid(
    lockGuardSchema,
    {
      schemaVersion: SCHEMA_VERSION,
      ownerId: resolved.ownerId,
      hostname: resolved.hostname,
      pid: resolved.pid,
      processStartedAt: resolved.processStartedAt,
      createdAt: at.toISOString(),
      expiresAt: new Date(millis + GUARD_TTL_MS).toISOString(),
    },
    'run lock guard does not match the schema',
    resolved.guardPath,
  );
};

const guardIdentity = (guard: LockGuardRecord): string => `${guard.ownerId}:${guard.createdAt}`;

const serializeGuardRecord = (guard: LockGuardRecord): string =>
  `${JSON.stringify(guard, null, 2)}\n`;

const readGuardRecord = async (
  resolved: ResolvedLockOptions,
): Promise<LockGuardRecord | undefined> => {
  let text: string | undefined;
  try {
    text = await resolved.fs.readFile(resolved.guardPath);
  } catch (error) {
    throw new LockIoError(resolved.guardPath, 'read the lock guard', error);
  }
  if (text === undefined) return undefined;
  return parseGuardRecord(resolved.guardPath, text);
};

const guardOwnerIsProvablyGone = async (
  guard: LockGuardRecord,
  resolved: ResolvedLockOptions,
  now: Date,
): Promise<boolean> => {
  if (Date.parse(guard.expiresAt) > now.getTime()) return false;
  if (normalizeHostname(guard.hostname) !== normalizeHostname(resolved.hostname)) return false;
  const identity = guardIdentity(guard);
  if (activeGuards.has(identity)) return false;
  // A guard with this handle's identity that is not active is leaked cleanup from this process,
  // not a live peer; removing it avoids a permanent self-deadlock after a failed unlink.
  if (
    guard.ownerId === resolved.ownerId &&
    guard.pid === resolved.pid &&
    guard.processStartedAt === resolved.processStartedAt
  ) {
    return true;
  }
  let probe: ProcessProbeResult;
  try {
    probe = await resolved.probe(guard.pid, guard.processStartedAt);
  } catch {
    return false;
  }
  if (probe.state === 'dead') return true;
  if (probe.state === 'unknown') return false;
  if (guard.processStartedAt === null || probe.startedAt === null) return false;
  const recorded = Date.parse(guard.processStartedAt);
  const observed = Date.parse(probe.startedAt);
  if (!Number.isFinite(recorded) || !Number.isFinite(observed)) return false;
  return recorded !== observed;
};

const acquireLockGuard = async (
  resolved: ResolvedLockOptions,
  operation: string,
): Promise<LockGuardRecord> => {
  for (let attempt = 0; attempt < GUARD_ATTEMPTS; attempt += 1) {
    const candidate = buildGuardRecord(resolved, resolved.clock.now());
    try {
      await resolved.fs.createExclusive(resolved.guardPath, serializeGuardRecord(candidate));
      activeGuards.add(guardIdentity(candidate));
      return candidate;
    } catch (error) {
      if (!isErrorCode(error, 'EEXIST')) {
        throw new LockIoError(resolved.guardPath, 'create the lock guard', error);
      }
    }

    const existing = await readGuardRecord(resolved);
    if (existing === undefined) continue;
    if (!(await guardOwnerIsProvablyGone(existing, resolved, resolved.clock.now()))) {
      throw new LockError(
        'lock-contended',
        `${resolved.guardPath}: another writer is ${operation}; retry after the guard expires`,
        resolved.guardPath,
      );
    }
    let removed: boolean;
    try {
      removed = await resolved.fs.unlink(resolved.guardPath);
    } catch (error) {
      throw new LockIoError(resolved.guardPath, 'remove a stale lock guard', error);
    }
    if (!removed) continue;
  }
  throw new LockError(
    'lock-contended',
    `${resolved.guardPath}: could not acquire the lock guard after ${String(GUARD_ATTEMPTS)} attempts`,
    resolved.guardPath,
  );
};

const releaseLockGuard = async (
  resolved: ResolvedLockOptions,
  guard: LockGuardRecord,
): Promise<void> => {
  const identity = guardIdentity(guard);
  try {
    const current = await readGuardRecord(resolved);
    if (current !== undefined && guardIdentity(current) === identity) {
      await resolved.fs.unlink(resolved.guardPath).catch(noop);
    }
  } catch {
    // Cleanup is best effort; an unreadable guard is left for the explicit recovery path.
  } finally {
    activeGuards.delete(identity);
  }
};

const withLockGuard = async <T>(
  resolved: ResolvedLockOptions,
  operation: string,
  run: () => Promise<T>,
): Promise<T> => {
  const guard = await acquireLockGuard(resolved, operation);
  try {
    return await run();
  } finally {
    await releaseLockGuard(resolved, guard);
  }
};

/**
 * Claims the run directory. An absent lock is created with fencing token 1; taking over a stale
 * claim continues from the old token, so every acquisition outranks the one it replaces.
 */
export const acquireRunLock = async (
  root: string,
  options: AcquireRunLockOptions,
): Promise<RunLockHandle> => {
  const resolved = resolveLockOptions(root, options);

  try {
    await resolved.fs.mkdir(resolved.root);
  } catch (error) {
    throw new LockIoError(resolved.path, 'create the run lock directory', error);
  }

  let observedToken = 0;
  for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
    const now = resolved.clock.now();
    const candidate = buildLockRecord(resolved, observedToken + 1, now, resolved.ttlMs);
    if (await tryCreateRecord(resolved, candidate)) {
      await resolved.fs.syncDirectory(resolved.root).catch(noop);
      return new RunLock(resolved, candidate);
    }

    const existing = await readExistingRecord(resolved);
    if (existing === undefined) continue;
    if (existing.fencingToken > observedToken) observedToken = existing.fencingToken;

    const verdict = await classifyExistingLock(existing, resolved, now);
    if (verdict.kind === 'held') {
      throw new LockHeldError(resolved.path, summarizeOwner(existing), verdict.reason);
    }

    let claimed: LockRecord | undefined;
    try {
      claimed = await withLockGuard(resolved, 'taking over a stale lock', async () => {
        // Re-read under the guard: a previous owner may have renewed or another takeover may
        // have completed between the first classification and the guard acquisition.
        const current = await readExistingRecord(resolved);
        if (current === undefined) return undefined;
        if (current.fencingToken > observedToken) observedToken = current.fencingToken;
        const at = resolved.clock.now();
        const recheck = await classifyExistingLock(current, resolved, at);
        if (recheck.kind === 'held') {
          throw new LockHeldError(resolved.path, summarizeOwner(current), recheck.reason);
        }
        const next = buildLockRecord(resolved, current.fencingToken + 1, at, resolved.ttlMs);
        await replaceLockRecord(
          resolved.fs,
          resolved.path,
          resolved.root,
          next,
          resolved.newTempId,
        );
        return next;
      });
    } catch (error) {
      if (error instanceof LockError && error.code === 'lock-contended') {
        // Another contender may be between taking the guard and publishing its claim. Give it
        // time to finish instead of exhausting the attempt budget on a tight loop.
        await delay(Math.min(10 * (attempt + 1), 50));
        continue;
      }
      throw error;
    }
    if (claimed !== undefined) {
      await resolved.fs.syncDirectory(resolved.root).catch(noop);
      return new RunLock(resolved, claimed);
    }
  }

  throw new LockError(
    'lock-contended',
    `${resolved.path}: could not claim the run lock after ${String(CREATE_ATTEMPTS)} attempts`,
    resolved.path,
  );
};

const TRANSIENT_FILE_ERRORS = new Set(['EACCES', 'EBUSY', 'EPERM']);
const RENAME_ATTEMPTS = 6;

const delay = (millis: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, millis);
  });

const replaceLockRecord = async (
  fs: LockFs,
  path: string,
  root: string,
  record: LockRecord,
  newTempId: () => string,
): Promise<void> => {
  const tempPath = `${path}.${newTempId()}.tmp`;
  try {
    await fs.writeFile(tempPath, serializeLockRecord(record));
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(tempPath, path);
        break;
      } catch (error) {
        const code = readErrorCode(error);
        // Windows refuses a replace while a reader has the destination open. The guard keeps
        // writers out, so a short bounded retry only waits for readers to close.
        if (
          code === undefined ||
          !TRANSIENT_FILE_ERRORS.has(code) ||
          attempt + 1 >= RENAME_ATTEMPTS
        ) {
          throw error;
        }
        await delay(5 * 2 ** attempt);
      }
    }
  } catch (error) {
    await fs.unlink(tempPath).catch(noop);
    throw new LockIoError(path, 'replace the lock record', error);
  }
  await fs.syncDirectory(root).catch(noop);
};

class RunLock implements RunLockHandle {
  private readonly resolved: ResolvedLockOptions;
  private readonly lockPath: string;
  private readonly root: string;
  private readonly fs: LockFs;
  private readonly clock: Clock;
  private readonly ttlMs: number;
  private readonly newTempId: () => string;
  private current: LockRecord;
  private released = false;

  constructor(resolved: ResolvedLockOptions, record: LockRecord) {
    this.resolved = resolved;
    this.lockPath = resolved.path;
    this.root = resolved.root;
    this.fs = resolved.fs;
    this.clock = resolved.clock;
    this.ttlMs = resolved.ttlMs;
    this.newTempId = resolved.newTempId;
    this.current = record;
  }

  get path(): string {
    return this.lockPath;
  }

  get record(): LockRecord {
    return this.current;
  }

  async renew(ttlMs: number = this.ttlMs): Promise<LockRecord> {
    const ttl = parseOrInvalid(
      lockTtlSchema,
      ttlMs,
      'renew ttlMs must be a positive integer of at most one day',
      this.lockPath,
    );
    if (this.released) {
      throw new LockLostError(this.lockPath, 'released', this.current.fencingToken);
    }

    return withLockGuard(this.resolved, 'renewing the lock', async () => {
      const current = await this.readOwnRecord();
      const now = this.clock.now();
      const millis = now.getTime();
      if (!Number.isFinite(millis)) {
        throw invalidInput('run lock clock returned an invalid instant', this.lockPath);
      }
      if (Date.parse(current.expiresAt) <= millis) {
        throw new LockLostError(this.lockPath, 'expired', this.current.fencingToken);
      }

      const next = parseOrInvalid(
        lockRecordSchema,
        {
          ...current,
          heartbeatAt: now.toISOString(),
          expiresAt: new Date(millis + ttl).toISOString(),
        },
        'renewed run lock record does not match the schema',
        this.lockPath,
      );
      // A replacement is written whole and renamed into place: a crash mid-renew leaves the
      // previous heartbeat, never a truncated record that the next reader would call corrupt.
      await replaceLockRecord(this.fs, this.lockPath, this.root, next, this.newTempId);
      this.current = next;
      return next;
    });
  }

  async release(): Promise<LockReleaseOutcome> {
    if (this.released) return { released: false, reason: 'absent' };

    return withLockGuard(this.resolved, 'releasing the lock', async () => {
      let text: string | undefined;
      try {
        text = await this.fs.readFile(this.lockPath);
      } catch (error) {
        throw new LockIoError(this.lockPath, 'read the run lock before release', error);
      }
      if (text === undefined) {
        this.released = true;
        return { released: false, reason: 'absent' };
      }

      let current: LockRecord;
      try {
        current = parseLockRecord(this.lockPath, text);
      } catch {
        return { released: false, reason: 'corrupt' };
      }
      if (!this.owns(current)) return { released: false, reason: 'not-owner' };

      let removed: boolean;
      try {
        removed = await this.fs.unlink(this.lockPath);
      } catch (error) {
        throw new LockIoError(this.lockPath, 'remove the run lock', error);
      }
      this.released = true;
      await this.fs.syncDirectory(this.root).catch(noop);
      return removed ? { released: true } : { released: false, reason: 'absent' };
    });
  }

  private async readOwnRecord(): Promise<LockRecord> {
    let text: string | undefined;
    try {
      text = await this.fs.readFile(this.lockPath);
    } catch (error) {
      throw new LockIoError(this.lockPath, 'read the run lock', error);
    }
    if (text === undefined) {
      throw new LockLostError(this.lockPath, 'missing', this.current.fencingToken);
    }
    let record: LockRecord;
    try {
      record = parseLockRecord(this.lockPath, text);
    } catch {
      throw new LockLostError(this.lockPath, 'corrupt', this.current.fencingToken);
    }
    if (!this.owns(record)) {
      throw new LockLostError(this.lockPath, 'replaced', this.current.fencingToken);
    }
    return record;
  }

  /**
   * `acquiredAt` is part of the identity: the same owner and token can reappear after a clean
   * release, and only the acquisition that wrote this record may renew or delete it.
   */
  private owns(record: LockRecord): boolean {
    return (
      record.ownerId === this.current.ownerId &&
      record.fencingToken === this.current.fencingToken &&
      record.acquiredAt === this.current.acquiredAt
    );
  }
}

const assertInstant = (now: Date, context: string): number => {
  const millis = now.getTime();
  if (!Number.isFinite(millis)) throw invalidInput(`${context} must be a valid instant`);
  return millis;
};

/** A task without a lease has nothing to expire: it is treated as expired. */
export const isLeaseExpired = (task: Task, now: Date): boolean => {
  const millis = assertInstant(now, 'lease check instant');
  const lease = task.lease;
  if (lease === undefined) return true;
  return Date.parse(lease.expiresAt) <= millis;
};

/** Throws `LeaseError` unless the caller still holds a live lease with the matching token. */
export const assertLeaseValid = (
  task: Task,
  owner: string,
  fencingToken: number,
  now: Date,
): TaskLease => {
  const millis = assertInstant(now, 'lease check instant');
  const lease = task.lease;
  if (lease === undefined) throw new LeaseError(task.id, 'missing');
  if (Date.parse(lease.expiresAt) <= millis) throw new LeaseError(task.id, 'expired');
  if (lease.owner !== owner) throw new LeaseError(task.id, 'owner');
  if (lease.fencingToken !== fencingToken) throw new LeaseError(task.id, 'fencing-token');
  return lease;
};

/**
 * Next claim on a task. The token is at least one past the attempt count and one past the
 * previous token, so a lease taken after a crash still outranks the claim it replaces.
 */
export const nextTaskLease = (task: Task, owner: string, now: Date, ttlMs: number): TaskLease => {
  const millis = assertInstant(now, 'lease start instant');
  const ownerId = parseOrInvalid(agentIdSchema, owner, 'lease owner must be an agent id');
  const ttl = parseOrInvalid(
    lockTtlSchema,
    ttlMs,
    'lease ttlMs must be a positive integer of at most one day',
  );
  const existing = task.lease;
  if (
    existing !== undefined &&
    Date.parse(existing.expiresAt) > millis &&
    existing.owner !== ownerId
  ) {
    throw new LeaseError(task.id, 'owner');
  }

  const fencingToken = Math.max(task.attempts + 1, (existing?.fencingToken ?? 0) + 1);
  return parseOrInvalid(
    taskLeaseSchema,
    {
      owner: ownerId,
      fencingToken,
      expiresAt: new Date(millis + ttl).toISOString(),
    },
    `task "${task.id}" lease does not match the schema`,
  );
};
