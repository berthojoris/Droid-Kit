import { randomUUID } from 'node:crypto';
import { isAbsolute, join, resolve } from 'node:path';

import {
  SCHEMA_VERSION,
  eventIdSchema,
  utcTimestampSchema,
  workflowEventSchema,
  type Sha256,
  type UtcTimestamp,
  type WorkflowEvent,
} from '../domain/index.js';

import { writeFileAtomic } from './atomic.js';
import { canonicalJson, eventContentHash } from './canonical.js';
import { systemClock, type Clock } from './clock.js';
import {
  CorruptJournalError,
  DuplicateEventError,
  JournalError,
  JournalIoError,
  RevisionMismatchError,
  type JournalCorruptionReason,
} from './errors.js';
import type { JournalFileHandle, JournalFs } from './fs-port.js';
import { projectEvents, type RunProjection } from './projection.js';

export const JOURNAL_FILE_NAME = 'events.jsonl';

export interface JournalOptions {
  /** Absolute directory holding `events.jsonl`, normally `.omd/runs/<runId>`. */
  readonly root: string;
  readonly fs: JournalFs;
  readonly clock?: Clock;
  readonly newEventId?: () => string;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * Caller-owned part of an event. `schemaVersion`, `revision` and `prevHash` are journal state and
 * are rejected at runtime if supplied; `eventId` and `at` are optional only to keep tests
 * deterministic.
 */
export type WorkflowEventDraft = DistributiveOmit<
  WorkflowEvent,
  'schemaVersion' | 'eventId' | 'revision' | 'at' | 'prevHash'
> & {
  readonly eventId?: string;
  readonly at?: UtcTimestamp;
};

export interface AppendedEvent {
  readonly event: WorkflowEvent;
  readonly hash: Sha256;
}

export interface JournalQuarantine {
  /** Position of the quarantined line in the pre-repair file, 1-based. */
  readonly line: number;
  readonly bytes: number;
  readonly corruptPath: string;
}

const JOURNAL_OWNED_FIELDS = ['schemaVersion', 'revision', 'prevHash'] as const;
const QUARANTINE_ATTEMPTS = 100;

interface ResolvedJournalOptions {
  readonly root: string;
  readonly eventsPath: string;
  readonly fs: JournalFs;
  readonly clock: Clock;
  readonly newEventId: () => string;
}

interface LineFailure {
  readonly kind: JournalCorruptionReason | 'duplicate-event';
  readonly line: number;
  readonly isFinalLine: boolean;
  readonly validPrefix: string;
  readonly tail: string;
  readonly eventId: string | undefined;
}

interface JournalContent {
  readonly events: readonly WorkflowEvent[];
  readonly hashes: readonly Sha256[];
  readonly eventIds: ReadonlySet<string>;
  readonly needsLeadingNewline: boolean;
}

interface ParsedJournal extends JournalContent {
  readonly failure: LineFailure | undefined;
}

interface LoadedJournal extends JournalContent {
  readonly quarantines: readonly JournalQuarantine[];
  /** Byte length of the file this handle observed, used to detect a foreign writer. */
  readonly fileSize: number;
}

type LineParse =
  | { readonly ok: true; readonly event: WorkflowEvent }
  | {
      readonly ok: false;
      readonly kind: JournalCorruptionReason | 'duplicate-event';
      readonly eventId: string | undefined;
    };

const resolveOptions = (options: JournalOptions): ResolvedJournalOptions => {
  if (!isAbsolute(options.root)) {
    throw new JournalError(
      'invalid-input',
      `journal root must be an absolute path, received "${options.root}"`,
      { path: options.root },
    );
  }
  const root = resolve(options.root);
  return {
    root,
    eventsPath: join(root, JOURNAL_FILE_NAME),
    fs: options.fs,
    clock: options.clock ?? systemClock,
    newEventId: options.newEventId ?? randomUUID,
  };
};

/** Issue paths and codes only: validation messages can echo caller payload values. */
const describeIssues = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(', ');

const parseJournalLine = (
  raw: string,
  expectedRevision: number,
  expectedPrevHash: Sha256 | undefined,
  expectedRunId: string | undefined,
  seenEventIds: ReadonlySet<string>,
): LineParse => {
  if (raw.trim() === '') return { ok: false, kind: 'invalid-json', eventId: undefined };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, kind: 'invalid-json', eventId: undefined };
  }
  const result = workflowEventSchema.safeParse(parsed);
  if (!result.success) return { ok: false, kind: 'invalid-event', eventId: undefined };
  const event = result.data;
  if (event.revision !== expectedRevision) {
    return { ok: false, kind: 'revision-sequence', eventId: event.eventId };
  }
  if (expectedRunId !== undefined && event.runId !== expectedRunId) {
    return { ok: false, kind: 'run-id-mismatch', eventId: event.eventId };
  }
  if (expectedPrevHash === undefined) {
    if (event.prevHash !== undefined) {
      return { ok: false, kind: 'hash-chain', eventId: event.eventId };
    }
  } else if (event.prevHash !== expectedPrevHash) {
    return { ok: false, kind: 'hash-chain', eventId: event.eventId };
  }
  if (seenEventIds.has(event.eventId)) {
    return { ok: false, kind: 'duplicate-event', eventId: event.eventId };
  }
  return { ok: true, event };
};

const parseJournalText = (text: string): ParsedJournal => {
  const endsWithNewline = text.endsWith('\n');
  const lines = endsWithNewline ? text.split('\n').slice(0, -1) : text.split('\n');
  let finalIndex = lines.length - 1;
  // Only empty trailing lines produced by extra newlines are tolerated; whitespace-only lines
  // carry junk bytes and must be treated as content so they can be quarantined.
  while (finalIndex >= 0 && (lines.at(finalIndex) ?? '') === '') finalIndex -= 1;

  const events: WorkflowEvent[] = [];
  const hashes: Sha256[] = [];
  const eventIds = new Set<string>();
  let offset = 0;

  for (const [index, raw] of lines.entries()) {
    if (index > finalIndex) break;
    const start = offset;
    offset = start + raw.length + 1;
    const parsed = parseJournalLine(
      raw,
      events.length + 1,
      hashes.at(-1),
      events[0]?.runId,
      eventIds,
    );
    if (!parsed.ok) {
      return {
        events,
        hashes,
        eventIds,
        needsLeadingNewline: false,
        failure: {
          kind: parsed.kind,
          line: index + 1,
          isFinalLine: index === finalIndex,
          validPrefix: text.slice(0, start),
          tail: text.slice(start),
          eventId: parsed.eventId,
        },
      };
    }
    events.push(parsed.event);
    hashes.push(eventContentHash(parsed.event));
    eventIds.add(parsed.event.eventId);
  }

  return {
    events,
    hashes,
    eventIds,
    needsLeadingNewline: !endsWithNewline && finalIndex >= 0,
    failure: undefined,
  };
};

const reserveQuarantinePath = async (options: ResolvedJournalOptions): Promise<string> => {
  // ":" is not a legal filename character on Windows, so the ISO stamp is made filesystem safe.
  const stamp = options.clock.now().toISOString().replaceAll(':', '-');
  for (let attempt = 1; attempt <= QUARANTINE_ATTEMPTS; attempt += 1) {
    const suffix = attempt === 1 ? '' : `-${String(attempt)}`;
    const candidate = join(options.root, `events.corrupt-${stamp}${suffix}.txt`);
    if ((await options.fs.stat(candidate)) === undefined) return candidate;
  }
  throw new JournalError('io', `${options.root}: no free events.corrupt-* file name`, {
    path: options.root,
  });
};

const loadJournal = async (options: ResolvedJournalOptions): Promise<LoadedJournal> => {
  try {
    await options.fs.mkdir(options.root);
  } catch (error) {
    throw new JournalIoError(options.root, 'create the journal directory', error);
  }

  let text: string | undefined;
  try {
    text = await options.fs.readFile(options.eventsPath);
  } catch (error) {
    throw new JournalIoError(options.eventsPath, 'read', error);
  }
  if (text === undefined || text === '') {
    return {
      events: [],
      hashes: [],
      eventIds: new Set<string>(),
      needsLeadingNewline: false,
      quarantines: [],
      fileSize: text === undefined ? 0 : Buffer.byteLength(text, 'utf8'),
    };
  }

  const parsed = parseJournalText(text);
  const content: JournalContent = {
    events: parsed.events,
    hashes: parsed.hashes,
    eventIds: parsed.eventIds,
    needsLeadingNewline: parsed.needsLeadingNewline,
  };
  const failure = parsed.failure;
  if (failure === undefined) {
    return { ...content, quarantines: [], fileSize: Buffer.byteLength(text, 'utf8') };
  }

  if (failure.kind === 'duplicate-event') {
    throw new DuplicateEventError(options.eventsPath, failure.eventId, failure.line);
  }
  const isTailOnly =
    failure.isFinalLine && (failure.kind === 'invalid-json' || failure.kind === 'invalid-event');
  if (!isTailOnly) {
    throw new CorruptJournalError(options.eventsPath, failure.line, failure.kind);
  }

  const corruptPath = await reserveQuarantinePath(options);
  try {
    // Evidence first: the tail is persisted before the journal is rewritten, so a crash between
    // the two steps leaves both the original file and a copy of the suspect bytes.
    await options.fs.writeFile(corruptPath, failure.tail, { sync: true });
  } catch (error) {
    throw new JournalIoError(corruptPath, 'write the quarantined journal tail', error);
  }
  try {
    await writeFileAtomic({
      fs: options.fs,
      path: options.eventsPath,
      directory: options.root,
      contents: failure.validPrefix,
      newTempId: options.newEventId,
    });
  } catch (error) {
    throw new JournalIoError(
      options.eventsPath,
      'rewrite the journal without the corrupt tail',
      error,
    );
  }

  return {
    events: content.events,
    hashes: content.hashes,
    eventIds: content.eventIds,
    // The prefix ends at a line boundary, or is empty when the first line was corrupt.
    needsLeadingNewline: false,
    fileSize: Buffer.byteLength(failure.validPrefix, 'utf8'),
    quarantines: [
      {
        line: failure.line,
        bytes: Buffer.byteLength(failure.tail, 'utf8'),
        corruptPath,
      },
    ],
  };
};

const noop = (): void => undefined;

export class EventJournal {
  private readonly rootPath: string;
  private readonly eventsPath: string;
  private readonly fs: JournalFs;
  private readonly clock: Clock;
  private readonly newEventId: () => string;
  private readonly events: WorkflowEvent[];
  private readonly hashes: Sha256[];
  private readonly eventIds: Set<string>;
  private readonly quarantineRecords: readonly JournalQuarantine[];
  private needsLeadingNewline: boolean;
  private fileSize: number;
  /** Set after a failed write: memory and disk may disagree until the journal is reopened. */
  private indeterminate = false;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(options: ResolvedJournalOptions, loaded: LoadedJournal) {
    this.rootPath = options.root;
    this.eventsPath = options.eventsPath;
    this.fs = options.fs;
    this.clock = options.clock;
    this.newEventId = options.newEventId;
    this.events = [...loaded.events];
    this.hashes = [...loaded.hashes];
    this.eventIds = new Set(loaded.eventIds);
    this.quarantineRecords = loaded.quarantines;
    this.needsLeadingNewline = loaded.needsLeadingNewline;
    this.fileSize = loaded.fileSize;
  }

  static async open(options: JournalOptions): Promise<EventJournal> {
    const resolved = resolveOptions(options);
    const loaded = await loadJournal(resolved);
    return new EventJournal(resolved, loaded);
  }

  get root(): string {
    return this.rootPath;
  }

  get path(): string {
    return this.eventsPath;
  }

  get lastRevision(): number {
    return this.events.length;
  }

  get lastHash(): Sha256 | undefined {
    return this.hashes.at(-1);
  }

  get quarantines(): readonly JournalQuarantine[] {
    return this.quarantineRecords;
  }

  readAll(): readonly WorkflowEvent[] {
    return [...this.events];
  }

  replay(): RunProjection {
    return projectEvents(this.events);
  }

  /**
   * Appends one event. `expectedRevision` is the revision the caller believes the journal is at
   * (0 for an empty journal); a mismatch means another writer won and the append is refused
   * before the file is touched.
   */
  async append(draft: WorkflowEventDraft, expectedRevision: number): Promise<AppendedEvent> {
    return this.enqueue(() => this.appendExclusive(draft, expectedRevision));
  }

  private async appendExclusive(
    draft: WorkflowEventDraft,
    expectedRevision: number,
  ): Promise<AppendedEvent> {
    for (const field of JOURNAL_OWNED_FIELDS) {
      if (Object.hasOwn(draft, field)) {
        throw new JournalError(
          'invalid-input',
          `event draft must not set "${field}"; the journal owns schemaVersion, revision and prevHash`,
          { path: this.eventsPath },
        );
      }
    }
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
      throw new JournalError('invalid-input', 'expectedRevision must be a non-negative integer', {
        path: this.eventsPath,
      });
    }
    if (this.indeterminate) {
      throw new JournalError(
        'io',
        `${this.eventsPath}: a previous append failed and left the journal in an unknown state; reopen before appending`,
        { path: this.eventsPath },
      );
    }

    const actualRevision = this.lastRevision;
    if (expectedRevision !== actualRevision) {
      throw new RevisionMismatchError(this.eventsPath, expectedRevision, actualRevision);
    }

    const expectedRunId = this.events[0]?.runId;
    if (expectedRunId !== undefined && draft.runId !== expectedRunId) {
      throw new JournalError(
        'invalid-input',
        `${this.eventsPath}: event runId does not match the journal's existing run`,
        { path: this.eventsPath },
      );
    }

    const eventId = draft.eventId ?? this.newEventId();
    if (!eventIdSchema.safeParse(eventId).success) {
      throw new JournalError('invalid-input', 'eventId must be a UUID', {
        path: this.eventsPath,
      });
    }
    if (this.eventIds.has(eventId)) {
      throw new DuplicateEventError(this.eventsPath, eventId);
    }

    const revision = actualRevision + 1;
    const at = draft.at ?? this.clock.now().toISOString();
    if (!utcTimestampSchema.safeParse(at).success) {
      throw new JournalError(
        'invalid-input',
        'event timestamp must be an ISO-8601 UTC instant ending in "Z"',
        { path: this.eventsPath, revision },
      );
    }

    const prevHash = this.lastHash;
    const candidate: Record<string, unknown> = {
      schemaVersion: SCHEMA_VERSION,
      eventId,
      runId: draft.runId,
      revision,
      at,
      actor: draft.actor,
      ...(prevHash === undefined ? {} : { prevHash }),
      type: draft.type,
      payload: draft.payload,
    };
    const parsed = workflowEventSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new JournalError(
        'invalid-input',
        `event does not match the workflow event schema (${describeIssues(parsed.error.issues)})`,
        { path: this.eventsPath, revision },
      );
    }

    const event = parsed.data;
    const hash = eventContentHash(event);
    const line = `${this.needsLeadingNewline ? '\n' : ''}${canonicalJson(event)}\n`;

    // The expected size is the cheap witness that this handle still owns the file. A stale handle
    // from a crashed process would otherwise append a second revision 1 and break the chain.
    let diskSize: number;
    try {
      diskSize = (await this.fs.stat(this.eventsPath))?.size ?? 0;
    } catch (error) {
      throw new JournalIoError(this.eventsPath, 'stat', error);
    }
    if (diskSize !== this.fileSize) {
      throw new RevisionMismatchError(
        this.eventsPath,
        expectedRevision,
        actualRevision,
        'external-change',
      );
    }

    // One write of the complete line plus fsync: a failure can only leave a torn suffix that the
    // next open quarantines, never a rewritten or shifted valid prefix. The line is the canonical
    // form of the event so the digest input is exactly the line with its prevHash member removed.
    await this.writeLine(line);

    this.events.push(event);
    this.hashes.push(hash);
    this.eventIds.add(event.eventId);
    this.needsLeadingNewline = false;
    this.fileSize += Buffer.byteLength(line, 'utf8');
    return { event, hash };
  }

  private async writeLine(line: string): Promise<void> {
    let handle: JournalFileHandle;
    try {
      handle = await this.fs.openAppend(this.eventsPath);
    } catch (error) {
      throw new JournalIoError(this.eventsPath, 'open for append', error);
    }
    try {
      await handle.write(line);
      await handle.sync();
      await handle.close();
    } catch (error) {
      await handle.close().catch(noop);
      this.indeterminate = true;
      throw new JournalIoError(this.eventsPath, 'append', error);
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.then(noop, noop);
    return result;
  }
}
