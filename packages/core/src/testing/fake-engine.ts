import {
  agentSpecSchema,
  sessionBackendSchema,
  sessionRefSchema,
  type AgentSpec,
  type SessionBackend,
  type SessionRef,
} from '../domain/index.js';
import {
  PortError,
  capabilityReportSchema,
  engineEventSchema,
  type CapabilityReport,
  type ClockPort,
  type EngineEvent,
  type EngineEventDraft,
  type EnginePort,
} from '../ports/index.js';
import { systemClock } from '../state/index.js';
import { settle } from './settle.js';

interface FakeSession {
  readonly ref: SessionRef;
  spec: AgentSpec;
  readonly queue: EngineEvent[];
  readonly waiters: Set<() => void>;
  ended: boolean;
}

export interface FakeEngineOptions {
  readonly backend?: SessionBackend;
  readonly report?: CapabilityReport;
  readonly clock?: ClockPort;
}

const issueCodes = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(',');

const eventId = (counter: number): string =>
  `00000000-0000-4000-8000-${counter.toString().padStart(12, '0')}`;

/** Scriptable engine used by tests and mock end-to-end flows. It never spawns or calls a SDK. */
export class FakeEngine implements EnginePort {
  readonly backend: SessionBackend;
  private readonly clock: ClockPort;
  private readonly report: CapabilityReport;
  private readonly sessions = new Map<string, FakeSession>();
  private counter = 0;

  constructor(options: FakeEngineOptions = {}) {
    this.backend = options.backend ?? 'exec';
    this.clock = options.clock ?? systemClock;
    this.report =
      options.report ??
      capabilityReportSchema.parse({
        schemaVersion: 1,
        backend: this.backend,
        supported: ['session', 'stream', 'interrupt', 'tools'],
        unsupported: ['worktree', 'vision', 'usage', 'workstreams'],
        checkedAt: this.clock.now().toISOString(),
      });
  }

  discover(): Promise<CapabilityReport> {
    return settle(() => capabilityReportSchema.parse(structuredClone(this.report)));
  }

  start(spec: AgentSpec, signal: AbortSignal): Promise<SessionRef> {
    return settle(() => {
      this.assertActive(signal);
      const parsed = agentSpecSchema.safeParse(spec);
      if (!parsed.success) {
        throw new PortError(
          'invalid-input',
          `agent spec is invalid (${issueCodes(parsed.error.issues)})`,
        );
      }
      const session = this.createSession(parsed.data);
      this.push(session, { type: 'session', status: 'started' });
      return session.ref;
    });
  }

  resume(ref: SessionRef, spec: AgentSpec, signal: AbortSignal): Promise<SessionRef> {
    return settle(() => {
      this.assertActive(signal);
      const session = this.requireSession(ref);
      const parsed = agentSpecSchema.safeParse(spec);
      if (!parsed.success) {
        throw new PortError(
          'invalid-input',
          `agent spec is invalid (${issueCodes(parsed.error.issues)})`,
        );
      }
      session.spec = parsed.data;
      this.push(session, { type: 'session', status: 'started', detail: 'resumed' });
      return session.ref;
    });
  }

  events(ref: SessionRef, signal: AbortSignal): AsyncIterable<EngineEvent> {
    const session = this.requireSession(ref);
    return this.iterate(session, signal);
  }

  interrupt(ref: SessionRef): Promise<void> {
    return settle(() => {
      const session = this.requireSession(ref);
      if (!session.ended) {
        this.push(session, { type: 'session', status: 'cancelled' });
        this.end(session);
      }
    });
  }

  /** Test hook: add a normalized event to a running fake session. */
  enqueue(ref: SessionRef, event: EngineEvent): void {
    const session = this.requireSession(ref);
    if (session.ended) throw new PortError('unknown-session', 'fake session already ended');
    const parsed = engineEventSchema.safeParse(event);
    if (!parsed.success) {
      throw new PortError(
        'invalid-input',
        `engine event is invalid (${issueCodes(parsed.error.issues)})`,
      );
    }
    this.queue(session, parsed.data);
  }

  /** Test hook: append a result and close the stream. */
  finish(ref: SessionRef, status: 'pass' | 'fail' | 'unknown' | 'blocked' = 'pass'): void {
    const session = this.requireSession(ref);
    if (session.ended) return;
    this.push(session, { type: 'result', status });
    this.push(session, {
      type: 'session',
      status: status === 'pass' ? 'completed' : 'failed',
    });
    this.end(session);
  }

  private createSession(spec: AgentSpec): FakeSession {
    this.counter += 1;
    const ref = sessionRefSchema.parse({
      id: `fake-session-${String(this.counter)}`,
      backend: sessionBackendSchema.parse(this.backend),
    });
    const session: FakeSession = {
      ref,
      spec,
      queue: [],
      waiters: new Set(),
      ended: false,
    };
    this.sessions.set(ref.id, session);
    return session;
  }

  private requireSession(ref: SessionRef): FakeSession {
    const parsed = sessionRefSchema.safeParse(ref);
    if (!parsed.success) throw new PortError('invalid-input', 'session reference is invalid');
    const session = this.sessions.get(parsed.data.id);
    if (session === undefined || session.ref.backend !== parsed.data.backend) {
      throw new PortError('unknown-session', 'fake session is not known');
    }
    return session;
  }

  private push(session: FakeSession, event: EngineEventDraft): void {
    this.counter += 1;
    const candidate = {
      schemaVersion: 1,
      eventId: eventId(this.counter),
      at: this.clock.now().toISOString(),
      ...event,
    };
    this.queue(session, engineEventSchema.parse(candidate));
  }

  private queue(session: FakeSession, event: EngineEvent): void {
    session.queue.push(event);
    for (const wake of session.waiters) wake();
    session.waiters.clear();
  }

  private end(session: FakeSession): void {
    session.ended = true;
    for (const wake of session.waiters) wake();
    session.waiters.clear();
  }

  private assertActive(signal: AbortSignal): void {
    if (signal.aborted) throw new PortError('aborted', 'engine operation was cancelled');
  }

  private async *iterate(session: FakeSession, signal: AbortSignal): AsyncGenerator<EngineEvent> {
    for (;;) {
      if (signal.aborted) throw new PortError('aborted', 'engine stream was cancelled');
      const next = session.queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (session.ended) return;
      await this.waitForEvent(session, signal);
    }
  }

  private waitForEvent(session: FakeSession, signal: AbortSignal): Promise<void> {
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
        reject(new PortError('aborted', 'engine stream was cancelled'));
      };
      session.waiters.add(wake);
      signal.addEventListener('abort', abort, { once: true });
    });
  }
}
