import { randomUUID } from 'node:crypto';

import { SCHEMA_VERSION, runIdSchema, type UtcTimestamp } from '../domain/index.js';
import { canonicalJson, systemClock, type Clock } from '../state/index.js';

import { WorkerError } from './errors.js';
import {
  mailboxMessageSchema,
  mailboxStateSchema,
  type MailboxMessage,
  type MailboxMessageDraft,
  type MailboxParticipant,
  type MailboxState,
} from './types.js';

const DEFAULT_LIMIT = 1_024;
const MAX_LIMIT = 4_096;

export interface MailboxOptions {
  readonly runId: string;
  readonly clock?: Clock;
  readonly newMessageId?: () => string;
  /** Bounded retained messages. A full mailbox rejects new work instead of dropping history. */
  readonly limit?: number;
}

interface ResolvedOptions {
  readonly runId: string;
  readonly clock: Clock;
  readonly newMessageId: () => string;
  readonly limit: number;
}

const describeIssues = (issues: readonly { path: PropertyKey[]; message: string }[]): string => {
  const issue = issues[0];
  if (issue === undefined) return 'validation failed';
  const path = issue.path.map(String).join('.');
  return path.length === 0 ? issue.message : `${path}: ${issue.message}`;
};

const resolveOptions = (options: MailboxOptions): ResolvedOptions => {
  const runId = runIdSchema.safeParse(options.runId);
  if (!runId.success) {
    throw new WorkerError('invalid-input', 'mailbox runId is not a run id');
  }
  const limit = options.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new WorkerError('invalid-input', `mailbox limit must be 1-${String(MAX_LIMIT)}`);
  }
  return {
    runId: runId.data,
    clock: options.clock ?? systemClock,
    newMessageId: options.newMessageId ?? randomUUID,
    limit,
  };
};

const validateDirection = (message: MailboxMessage): void => {
  if (message.type === 'assign' || message.type === 'stop') {
    if (message.from !== 'leader' || message.to !== message.workerId) {
      throw new WorkerError(
        'invalid-input',
        `${message.type} must be sent from the leader to the assigned worker`,
      );
    }
    return;
  }
  if (message.to !== 'leader' || message.from !== message.workerId) {
    throw new WorkerError(
      'invalid-input',
      `${message.type} must be sent from the worker to the leader`,
    );
  }
};

/** Fields that identify a message; `sequence` and `at` are mailbox-assigned delivery metadata. */
const messageIdentity = (message: MailboxMessage): string =>
  canonicalJson({ ...message, sequence: 0, at: '' });

const cloneMessage = (message: MailboxMessage): MailboxMessage =>
  message.type === 'report'
    ? { ...message, evidenceIds: [...message.evidenceIds] }
    : { ...message };

const nowIso = (clock: Clock): UtcTimestamp => {
  const now = clock.now();
  if (!Number.isFinite(now.getTime())) {
    throw new WorkerError('invalid-input', 'mailbox clock returned an invalid instant');
  }
  return now.toISOString();
};

/**
 * Deterministic, append-only mailbox for one run. It stores normalized protocol messages, not
 * prompts, and assigns a gap-free sequence. A duplicated message id is idempotent only when the
 * content is identical. Persistence and cross-process locking are the caller's responsibility.
 */
export class Mailbox {
  private readonly options: ResolvedOptions;
  private readonly messages: MailboxMessage[] = [];
  private readonly byId = new Map<string, MailboxMessage>();
  private readonly acked = new Set<string>();
  private sequence = 0;

  constructor(options: MailboxOptions) {
    this.options = resolveOptions(options);
  }

  get runId(): string {
    return this.options.runId;
  }

  get size(): number {
    return this.messages.length;
  }

  get limit(): number {
    return this.options.limit;
  }

  remaining(): number {
    return this.options.limit - this.messages.length;
  }

  send(draft: MailboxMessageDraft): MailboxMessage {
    const identity = {
      ...draft,
      messageId: draft.messageId ?? this.options.newMessageId(),
      at: draft.at ?? nowIso(this.options.clock),
    };
    const existing = this.byId.get(identity.messageId);
    const candidate = {
      schemaVersion: SCHEMA_VERSION,
      runId: this.options.runId,
      sequence: existing?.sequence ?? this.sequence + 1,
      ...identity,
    };
    const parsed = mailboxMessageSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new WorkerError(
        'invalid-input',
        `mailbox message is invalid (${describeIssues(parsed.error.issues)})`,
      );
    }
    const message = parsed.data;
    if (message.runId !== this.options.runId) {
      throw new WorkerError('invalid-input', 'mailbox message belongs to a different run');
    }
    validateDirection(message);
    if (existing !== undefined) {
      if (messageIdentity(existing) !== messageIdentity(message)) {
        throw new WorkerError('duplicate-message', 'mailbox message id was already used');
      }
      return cloneMessage(existing);
    }
    if (this.messages.length >= this.options.limit) {
      throw new WorkerError('mailbox-full', 'mailbox reached its retained message limit');
    }
    this.sequence += 1;
    const next = mailboxMessageSchema.parse({ ...message, sequence: this.sequence });
    this.messages.push(next);
    this.byId.set(next.messageId, next);
    return cloneMessage(next);
  }

  list(): readonly MailboxMessage[] {
    return this.messages.map((message) => cloneMessage(message));
  }

  /** Messages addressed to a participant that have not been acknowledged yet, in sequence order. */
  pending(participant: MailboxParticipant): readonly MailboxMessage[] {
    return this.messages
      .filter((message) => message.to === participant && !this.acked.has(message.messageId))
      .map((message) => cloneMessage(message));
  }

  ack(participant: MailboxParticipant, messageId: string): void {
    const message = this.byId.get(messageId);
    if (message === undefined) {
      throw new WorkerError('unknown-message', 'mailbox message is not known');
    }
    if (message.to !== participant) {
      throw new WorkerError('invalid-input', 'mailbox message is addressed to another participant');
    }
    this.acked.add(messageId);
  }

  exportState(): MailboxState {
    return mailboxStateSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      runId: this.options.runId,
      messages: this.list(),
      acked: [...this.acked].sort(),
    });
  }

  static restore(raw: unknown, options: MailboxOptions): Mailbox {
    const parsed = mailboxStateSchema.safeParse(raw);
    if (!parsed.success) {
      throw new WorkerError(
        'invalid-input',
        `mailbox state is invalid (${describeIssues(parsed.error.issues)})`,
      );
    }
    const mailbox = new Mailbox(options);
    if (parsed.data.runId !== mailbox.runId) {
      throw new WorkerError('state-invalid', 'mailbox state belongs to a different run');
    }
    if (parsed.data.messages.length > mailbox.limit) {
      throw new WorkerError('state-invalid', 'mailbox state exceeds the configured limit');
    }
    const ids = new Set<string>();
    for (const [index, message] of parsed.data.messages.entries()) {
      if (message.runId !== mailbox.runId) {
        throw new WorkerError('state-invalid', 'mailbox message belongs to a different run');
      }
      if (message.sequence !== index + 1) {
        throw new WorkerError('state-invalid', 'mailbox sequence must be contiguous from one');
      }
      if (ids.has(message.messageId)) {
        throw new WorkerError('state-invalid', 'mailbox state contains a duplicate message id');
      }
      validateDirection(message);
      ids.add(message.messageId);
      mailbox.messages.push(message);
      mailbox.byId.set(message.messageId, message);
    }
    for (const messageId of parsed.data.acked) {
      if (!ids.has(messageId)) {
        throw new WorkerError('state-invalid', 'mailbox ack references an unknown message');
      }
      mailbox.acked.add(messageId);
    }
    mailbox.sequence = parsed.data.messages.length;
    return mailbox;
  }
}
