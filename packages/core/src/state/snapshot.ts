import { randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';

import { z } from 'zod';

import {
  SCHEMA_VERSION,
  agentIdSchema,
  evidenceIdSchema,
  nonNegativeIntSchema,
  runIdSchema,
  sha256Schema,
  taskSchema,
  utcTimestampSchema,
} from '../domain/index.js';

import { writeFileAtomic } from './atomic.js';
import { systemClock, type Clock } from './clock.js';
import { JournalError, JournalIoError, SnapshotMismatchError } from './errors.js';
import type { DirectorySyncOutcome, JournalFs } from './fs-port.js';
import { projectedRunSchema, type RunProjection } from './projection.js';

export const SNAPSHOT_FILE_NAME = 'snapshot.json';

/**
 * Materialized view of the journal at a revision. It is a cache of the event log, never an
 * authority: every read is compared against the caller's expectation before it is trusted.
 */
export const snapshotSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  runId: runIdSchema,
  revision: nonNegativeIntSchema,
  lastEventHash: sha256Schema,
  generatedAt: utcTimestampSchema,
  run: projectedRunSchema.nullable(),
  tasks: z.array(taskSchema),
  evidenceIds: z.array(evidenceIdSchema),
  agentIds: z.array(agentIdSchema),
});
export type RunSnapshot = z.infer<typeof snapshotSchema>;

export interface SnapshotStoreOptions {
  readonly root: string;
  readonly fs: JournalFs;
  readonly clock?: Clock;
  readonly newTempId?: () => string;
}

export interface SnapshotExpectation {
  readonly runId?: string | undefined;
  readonly revision?: number | undefined;
  readonly lastEventHash?: string | undefined;
}

export interface SnapshotWriteResult {
  readonly path: string;
  readonly snapshot: RunSnapshot;
  readonly directorySync: DirectorySyncOutcome;
}

const resolveRoot = (root: string): string => {
  if (!isAbsolute(root)) {
    throw new JournalError(
      'invalid-input',
      `snapshot root must be an absolute path, received "${root}"`,
      { path: root },
    );
  }
  return resolve(root);
};

export class SnapshotStore {
  private readonly root: string;
  private readonly snapshotPath: string;
  private readonly fs: JournalFs;
  private readonly clock: Clock;
  private readonly newTempId: () => string;

  constructor(options: SnapshotStoreOptions) {
    this.root = resolveRoot(options.root);
    this.snapshotPath = join(this.root, SNAPSHOT_FILE_NAME);
    this.fs = options.fs;
    this.clock = options.clock ?? systemClock;
    this.newTempId = options.newTempId ?? randomUUID;
  }

  get path(): string {
    return this.snapshotPath;
  }

  async writeSnapshot(projection: RunProjection): Promise<SnapshotWriteResult> {
    if (projection.runId === null || projection.lastEventHash === undefined) {
      throw new JournalError(
        'invalid-input',
        `${this.snapshotPath}: an empty journal has no run id or hash to snapshot`,
        { path: this.snapshotPath },
      );
    }

    const snapshot = snapshotSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      runId: projection.runId,
      revision: projection.revision,
      lastEventHash: projection.lastEventHash,
      generatedAt: this.clock.now().toISOString(),
      run: projection.run,
      tasks: [...projection.tasks],
      evidenceIds: [...projection.evidenceIds],
      agentIds: [...projection.agentIds],
    });

    let directorySync: DirectorySyncOutcome;
    try {
      await this.fs.mkdir(this.root);
      directorySync = await writeFileAtomic({
        fs: this.fs,
        path: this.snapshotPath,
        directory: this.root,
        contents: `${JSON.stringify(snapshot, null, 2)}\n`,
        newTempId: this.newTempId,
      });
    } catch (error) {
      if (error instanceof JournalError) throw error;
      throw new JournalIoError(this.snapshotPath, 'write the snapshot', error);
    }

    return { path: this.snapshotPath, snapshot, directorySync };
  }

  /** Reads the snapshot and, when expectations are supplied, refuses a stale or foreign one. */
  async readSnapshot(expectation: SnapshotExpectation = {}): Promise<RunSnapshot> {
    let text: string | undefined;
    try {
      text = await this.fs.readFile(this.snapshotPath);
    } catch (error) {
      throw new JournalIoError(this.snapshotPath, 'read the snapshot', error);
    }
    if (text === undefined) throw new SnapshotMismatchError(this.snapshotPath, 'missing');

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new SnapshotMismatchError(this.snapshotPath, 'malformed', 'not JSON');
    }
    const parsed = snapshotSchema.safeParse(raw);
    if (!parsed.success) {
      throw new SnapshotMismatchError(this.snapshotPath, 'malformed', 'schema mismatch');
    }
    const snapshot = parsed.data;
    if (snapshot.run !== null && snapshot.run.id !== snapshot.runId) {
      throw new SnapshotMismatchError(
        this.snapshotPath,
        'malformed',
        'run id disagrees with runId',
      );
    }

    if (expectation.runId !== undefined && expectation.runId !== snapshot.runId) {
      throw new SnapshotMismatchError(
        this.snapshotPath,
        'run',
        `expected ${expectation.runId}, found ${snapshot.runId}`,
      );
    }
    if (expectation.revision !== undefined && expectation.revision !== snapshot.revision) {
      throw new SnapshotMismatchError(
        this.snapshotPath,
        'revision',
        `expected ${String(expectation.revision)}, found ${String(snapshot.revision)}`,
      );
    }
    if (
      expectation.lastEventHash !== undefined &&
      expectation.lastEventHash !== snapshot.lastEventHash
    ) {
      throw new SnapshotMismatchError(
        this.snapshotPath,
        'hash',
        `expected ${expectation.lastEventHash}, found ${snapshot.lastEventHash}`,
      );
    }
    return snapshot;
  }
}
