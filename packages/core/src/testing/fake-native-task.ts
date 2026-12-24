import { randomUUID } from 'node:crypto';

import type { z } from 'zod';

import { SCHEMA_VERSION, type EvidenceStatus } from '../domain/index.js';
import {
  PortError,
  nativeTaskEventSchema,
  nativeTaskRefSchema,
  nativeTaskSpecSchema,
  type ClockPort,
  type NativeTaskEvent,
  type NativeTaskPort,
  type NativeTaskRef,
  type NativeTaskSpec,
} from '../ports/index.js';
import { systemClock } from '../state/index.js';
import { settle } from './settle.js';

interface FakeNativeSession {
  readonly ref: NativeTaskRef;
  readonly spec: NativeTaskSpec;
  readonly queue: NativeTaskEvent[];
  readonly waiters: Set<() => void>;
  ended: boolean;
}

export interface FakeNativeTaskOptions {
  readonly clock?: ClockPort;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type NativeTaskEventDraft = DistributiveOmit<
  z.input<typeof nativeTaskEventSchema>,
  'schemaVersion' | 'eventId' | 'at'
>;

const issueCodes = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(',');

const nowIso = (clock: ClockPort): string => clock.now().toISOString();

/**
 * Contract double for the native Task bridge. It never invokes Droid, spawns a process or claims
 * that a real Task ran; a test drives the status and result events.
 */
export class FakeNativeTask implements NativeTaskPort {
  private readonly clock: ClockPort;
  private readonly sessions = new Map<string, FakeNativeSession>();
  private readonly stopped: string[] = [];
  private counter = 0;

  constructor(options: FakeNativeTaskOptions = {}) {
    this.clock = options.clock ?? systemClock;
  }

  get stoppedTaskIds(): readonly string[] {
    return [...this.stopped];
  }

  launch(spec: NativeTaskSpec, signal: AbortSignal): Promise<NativeTaskRef> {
    return settle(() => {
      if (signal.aborted) throw new PortError('aborted', 'native Task launch was cancelled');
      const parsed = nativeTaskSpecSchema.safeParse(spec);
      if (!parsed.success) {
        throw new PortError(
          'invalid-input',
          `native Task spec is invalid (${issueCodes(parsed.error.issues)})`,
        );
      }
      const duplicate = [...this.sessions.values()].find(
        (session) => session.spec.taskId === parsed.data.taskId && !session.ended,
      );
      if (duplicate !== undefined) {
        throw new PortError('state-conflict', 'native Task already launched for this task');
      }
      this.counter += 1;
      const ref = nativeTaskRefSchema.parse({
        id: `fake-native-${String(this.counter)}`,
        runId: parsed.data.runId,
        taskId: parsed.data.taskId,
        backend: 'native-task',
      });
      const session: FakeNativeSession = {
        ref,
        spec: parsed.data,
        queue: [],
        waiters: new Set(),
        ended: false,
      };
      this.sessions.set(ref.id, session);
      this.push(session, { type: 'status', status: 'started' });
      return ref;
    });
  }

  events(ref: NativeTaskRef, signal: AbortSignal): AsyncIterable<NativeTaskEvent> {
    const session = this.requireSession(ref);
    return this.iterate(session, signal);
  }

  stop(ref: NativeTaskRef): Promise<void> {
    return settle(() => {
      const session = this.requireSession(ref);
      if (!this.stopped.includes(session.ref.taskId)) this.stopped.push(session.ref.taskId);
      this.end(session);
    });
  }

  /** Test hook: append a native Task event; the fake stamps the canonical envelope. */
  emit(ref: NativeTaskRef, event: NativeTaskEventDraft): void {
    const session = this.requireSession(ref);
    if (session.ended) throw new PortError('unknown-session', 'native Task already ended');
    this.push(session, event);
  }

  /** Test hook: append a result and close the stream. */
  finish(
    ref: NativeTaskRef,
    status: EvidenceStatus = 'pass',
    evidenceIds: readonly string[] = [],
  ): void {
    const session = this.requireSession(ref);
    if (session.ended) return;
    this.push(session, { type: 'result', status, evidenceIds: [...evidenceIds] });
    this.end(session);
  }

  private requireSession(ref: NativeTaskRef): FakeNativeSession {
    const parsed = nativeTaskRefSchema.safeParse(ref);
    if (!parsed.success) throw new PortError('invalid-input', 'native Task reference is invalid');
    const session = this.sessions.get(parsed.data.id);
    if (session === undefined) {
      throw new PortError('unknown-session', 'native Task is not known');
    }
    return session;
  }

  private push(session: FakeNativeSession, draft: NativeTaskEventDraft): void {
    const parsed = nativeTaskEventSchema.safeParse({
      schemaVersion: SCHEMA_VERSION,
      eventId: randomUUID(),
      at: nowIso(this.clock),
      ...draft,
    });
    if (!parsed.success) {
      throw new PortError(
        'invalid-input',
        `native Task event is invalid (${issueCodes(parsed.error.issues)})`,
      );
    }
    session.queue.push(parsed.data);
    for (const wake of session.waiters) wake();
    session.waiters.clear();
  }

  private end(session: FakeNativeSession): void {
    session.ended = true;
    for (const wake of session.waiters) wake();
    session.waiters.clear();
  }

  private async *iterate(
    session: FakeNativeSession,
    signal: AbortSignal,
  ): AsyncGenerator<NativeTaskEvent> {
    for (;;) {
      if (signal.aborted) throw new PortError('aborted', 'native Task stream was cancelled');
      const next = session.queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (session.ended) return;
      await this.waitForEvent(session, signal);
    }
  }

  private waitForEvent(session: FakeNativeSession, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        session.waiters.delete(wake);
        signal.removeEventListener('abort', abort);
      };
      const wake = (): void => {
        cleanup();
        resolve();
      };
      const abort = (): void => {
        cleanup();
        reject(new PortError('aborted', 'native Task stream was cancelled'));
      };
      session.waiters.add(wake);
      signal.addEventListener('abort', abort, { once: true });
    });
  }
}
