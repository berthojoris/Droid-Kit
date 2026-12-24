import {
  nonNegativeIntSchema,
  runIdSchema,
  workflowEventSchema,
  type WorkflowEvent,
} from '../domain/index.js';
import { PortError, type StatePort, type StateView } from '../ports/index.js';
import { projectEvents } from '../state/index.js';
import { settle } from './settle.js';

const issueCodes = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(',');

/** In-memory StatePort with journal-equivalent expected-revision and run-id checks. */
export class FakeState implements StatePort {
  private readonly events = new Map<string, WorkflowEvent[]>();

  read(runId: string): Promise<StateView> {
    return settle(() => {
      const parsed = runIdSchema.safeParse(runId);
      if (!parsed.success) throw new PortError('invalid-input', 'run id is invalid');
      const events = this.events.get(parsed.data);
      if (events === undefined || events.length === 0) {
        throw new PortError('state-conflict', 'run has no events');
      }
      return projectEvents(events);
    });
  }

  append(runId: string, expectedRevision: number, event: WorkflowEvent): Promise<number> {
    return settle(() => {
      const parsedRun = runIdSchema.safeParse(runId);
      if (!parsedRun.success) throw new PortError('invalid-input', 'run id is invalid');
      const parsedRevision = nonNegativeIntSchema.safeParse(expectedRevision);
      if (!parsedRevision.success) {
        throw new PortError('invalid-input', 'expected revision is invalid');
      }
      const parsedEvent = workflowEventSchema.safeParse(event);
      if (!parsedEvent.success) {
        throw new PortError(
          'invalid-input',
          `workflow event is invalid (${issueCodes(parsedEvent.error.issues)})`,
        );
      }
      if (parsedEvent.data.runId !== parsedRun.data) {
        throw new PortError('state-conflict', 'event belongs to a different run');
      }
      const events = this.events.get(parsedRun.data) ?? [];
      if (parsedRevision.data !== events.length) {
        throw new PortError('state-conflict', 'expected revision does not match the journal head');
      }
      if (parsedEvent.data.revision !== parsedRevision.data + 1) {
        throw new PortError('state-conflict', 'event revision is not the next revision');
      }
      events.push(parsedEvent.data);
      this.events.set(parsedRun.data, events);
      return parsedEvent.data.revision;
    });
  }
}
