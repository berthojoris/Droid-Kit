import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  hasControlCharacters,
  runIdSchema,
} from '../domain/index.js';
import { systemClock, type Clock } from '../state/clock.js';
import type { LockFileStat, LockFs } from '../state/lock.js';

import { RecoveryError } from './errors.js';
import {
  CANCEL_REASON_MAX_LENGTH,
  cancelRequestSchema,
  type CancelRequest,
  type CancelRequestInput,
} from './types.js';

export const CANCEL_INTENT_FILE_NAME = 'cancel.intent';
export const CANCEL_REQUEST_FILE_NAME = 'cancel.json';

const DEFAULT_REASON = 'user cancelled the run';
const DEFAULT_REQUESTER = 'user';
const FALLBACK_TIMESTAMP = '1970-01-01T00:00:00.000Z';

const stripControlCharacters = (value: string): string => {
  let result = '';
  for (const character of value) {
    result += hasControlCharacters(character) ? ' ' : character;
  }
  return result;
};

const sanitizeReason = (value: string | undefined): string => {
  const normalized = stripControlCharacters(value ?? '').trim();
  if (normalized.length === 0) return DEFAULT_REASON;
  return normalized.slice(0, CANCEL_REASON_MAX_LENGTH).trim() || DEFAULT_REASON;
};

const invalidRecord = (path: string): RecoveryError =>
  new RecoveryError('state-invalid', `${path}: the cancel record is invalid`);

const readErrorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null) return undefined;
  if (!('code' in error)) return undefined;
  const { code } = error;
  return typeof code === 'string' ? code : undefined;
};

const fallbackRequest = (runId: string, requestedAt = FALLBACK_TIMESTAMP): CancelRequest =>
  cancelRequestSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    runId,
    requestedAt,
    requestedBy: 'unknown',
    reason: 'stop intent recorded without metadata',
  });

/**
 * The empty `cancel.intent` file is the durable, atomic stop authority: creating it with `wx`
 * publishes the intent even if the process dies before the metadata is written. `cancel.json`
 * carries the requester and reason as best-effort metadata; a missing or corrupt metadata file
 * still means cancelled, while metadata without the marker fails closed.
 */
export class RunCancelStore {
  readonly directory: string;
  readonly intentPath: string;
  readonly path: string;
  private readonly fs: LockFs;
  private readonly clock: Clock;
  private readonly runId: string;

  constructor(options: {
    readonly runRoot: string;
    readonly runId: string;
    readonly fs: LockFs;
    readonly clock?: Clock;
  }) {
    const root = absolutePathSchema.safeParse(options.runRoot);
    if (!root.success) {
      throw new RecoveryError('invalid-input', 'cancel store run root must be an absolute path');
    }
    const id = runIdSchema.safeParse(options.runId);
    if (!id.success) {
      throw new RecoveryError('invalid-input', 'cancel store run id is invalid');
    }
    this.directory = resolve(root.data);
    this.intentPath = join(this.directory, CANCEL_INTENT_FILE_NAME);
    this.path = join(this.directory, CANCEL_REQUEST_FILE_NAME);
    this.fs = options.fs;
    this.clock = options.clock ?? systemClock;
    this.runId = id.data;
  }

  /** `undefined` means no stop was requested; malformed orphan metadata fails closed. */
  async read(): Promise<CancelRequest | undefined> {
    let intent: LockFileStat | undefined;
    try {
      intent = await this.fs.stat(this.intentPath);
    } catch (error) {
      throw new RecoveryError('io', `${this.intentPath}: cancel intent could not be read`, {
        cause: error,
      });
    }

    if (intent === undefined) {
      let orphan: LockFileStat | undefined;
      try {
        orphan = await this.fs.stat(this.path);
      } catch (error) {
        throw new RecoveryError('io', `${this.path}: cancel record could not be read`, {
          cause: error,
        });
      }
      if (orphan === undefined) return undefined;
      throw invalidRecord(this.path);
    }
    if (intent.kind !== 'file') throw invalidRecord(this.intentPath);

    const metadata = await this.readMetadata();
    return metadata ?? fallbackRequest(this.runId);
  }

  /**
   * Publishes the stop intent before callers interrupt workers. The marker is created with
   * exclusive semantics; metadata is written afterward and is never allowed to replace a marker.
   */
  async request(input: CancelRequestInput = {}): Promise<CancelRequest> {
    const existing = await this.read();
    if (existing !== undefined) return existing;

    const record = {
      schemaVersion: SCHEMA_VERSION,
      runId: this.runId,
      requestedAt: this.clock.now().toISOString(),
      requestedBy: (input.requestedBy ?? DEFAULT_REQUESTER).trim(),
      reason: sanitizeReason(input.reason),
    };
    const parsed = cancelRequestSchema.safeParse(record);
    if (!parsed.success) {
      throw new RecoveryError('invalid-input', 'cancel request identity or reason is invalid');
    }

    try {
      await this.fs.mkdir(this.directory);
    } catch (error) {
      throw new RecoveryError('io', 'cancel intent could not be recorded', { cause: error });
    }

    try {
      await this.fs.createExclusive(this.intentPath, '');
    } catch (error) {
      if (readErrorCode(error) !== 'EEXIST') {
        throw new RecoveryError('io', 'cancel intent could not be recorded', { cause: error });
      }
      const raced = await this.read();
      if (raced !== undefined) return raced;
      throw new RecoveryError('io', 'cancel intent could not be recorded', { cause: error });
    }

    // The marker is already terminal; persist details when the writer survives the next steps.
    await this.fs.syncDirectory(this.directory).catch(() => 'unsupported');

    const temporary = join(this.directory, `.cancel-${randomUUID()}.tmp`);
    try {
      const contents = `${JSON.stringify(parsed.data, null, 2)}\n`;
      await this.fs.writeFile(temporary, contents);
      await this.fs.rename(temporary, this.path);
      await this.fs.syncDirectory(this.directory);
    } catch {
      await this.fs.unlink(temporary).catch(() => false);
    }
    return parsed.data;
  }

  private async readMetadata(): Promise<CancelRequest | undefined> {
    let stat: LockFileStat | undefined;
    try {
      stat = await this.fs.stat(this.path);
    } catch {
      return undefined;
    }
    if (stat === undefined || stat.kind !== 'file') return undefined;

    let text: string | undefined;
    try {
      text = await this.fs.readFile(this.path);
    } catch {
      return undefined;
    }
    if (text === undefined) return undefined;

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return undefined;
    }
    const parsed = cancelRequestSchema.safeParse(raw);
    if (!parsed.success) return undefined;
    return parsed.data.runId === this.runId ? parsed.data : undefined;
  }
}
