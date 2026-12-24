import { describe, expect, it } from 'vitest';

import {
  EVENT_TYPES,
  eventEnvelopeSchema,
  runCreatedEventSchema,
  runTransitionedEventSchema,
  taskSchema,
  workflowEventSchema,
  type WorkflowEventType,
} from '../../src/domain/index.js';
import { loadValidFixture } from './fixtures.js';

const SHA256_HEX = '6cf124c075da213f83cb00ae3e60801a3c3bebfb290bc370814205a58d387738';
const taskForEvent = taskSchema.parse(loadValidFixture('task.v1.json'));
const createdEvent = runCreatedEventSchema.parse(loadValidFixture('event.v1.json'));
const transitionEvent = runTransitionedEventSchema.parse(
  loadValidFixture('event.run-transitioned.v1.json'),
);

const MINIMAL_PAYLOADS: Record<WorkflowEventType, Record<string, unknown>> = {
  'run.created': {
    projectRoot: '/work/omd-project',
    gitCommonDir: '/work/omd-project/.git',
    worktreePath: '/work/omd-project',
    stateRoot: '/work/omd-project/.omd',
  },
  'run.transitioned': { from: 'created', to: 'clarifying' },
  'plan.updated': { planId: 'plan-0002', planRevision: 2, planSha256: SHA256_HEX },
  'task.created': { task: taskForEvent },
  'task.transitioned': { taskId: 'T007-domain-schemas', from: 'ready', to: 'leased' },
  'task.leased': {
    taskId: 'T007-domain-schemas',
    owner: 'agent-7f3a',
    fencingToken: 4,
    expiresAt: '2024-05-01T11:00:00Z',
  },
  'task.reported': {
    taskId: 'T007-domain-schemas',
    agentId: 'agent-7f3a',
    evidenceIds: ['ev-0001'],
  },
  'evidence.recorded': { evidenceId: 'ev-0001', status: 'pass' },
  'worker.started': {
    agentId: 'agent-7f3a',
    taskId: 'T007-domain-schemas',
    backend: 'sdk',
  },
  'worker.stopped': { agentId: 'agent-7f3a' },
  'run.blocked': { reason: 'Waiting on the scaffold task', blockedByTaskId: 'T006-scaffold' },
  'run.failed': { reason: 'Verifier crashed' },
  'run.cancelled': { reason: 'User cancelled the run' },
  'run.completed': { planRevision: 2 },
};

const eventFor = (type: WorkflowEventType): Record<string, unknown> => ({
  schemaVersion: 1,
  eventId: createdEvent.eventId,
  runId: createdEvent.runId,
  revision: 5,
  at: '2024-05-01T10:30:00Z',
  actor: 'leader',
  type,
  payload: MINIMAL_PAYLOADS[type],
});

describe('workflowEventSchema', () => {
  it('accepts the run.created fixture', () => {
    expect(createdEvent.type).toBe('run.created');
    expect(createdEvent.payload.stateRoot).toBe('/work/omd-project/.omd');
  });

  it('accepts the run.transitioned fixture', () => {
    expect(transitionEvent.payload.from).toBe('created');
    expect(transitionEvent.payload.to).toBe('clarifying');
  });

  it('accepts a minimal event for every documented type', () => {
    for (const type of EVENT_TYPES) {
      expect(workflowEventSchema.safeParse(eventFor(type)).success, type).toBe(true);
    }
  });

  it('rejects a payload that belongs to another event type', () => {
    const mismatches: readonly [WorkflowEventType, WorkflowEventType][] = [
      ['run.completed', 'run.created'],
      ['task.leased', 'task.reported'],
      ['evidence.recorded', 'worker.started'],
      ['run.transitioned', 'run.completed'],
    ];
    for (const [type, payloadType] of mismatches) {
      const event = { ...eventFor(type), payload: MINIMAL_PAYLOADS[payloadType] };
      expect(workflowEventSchema.safeParse(event).success, `${type} <- ${payloadType}`).toBe(false);
    }
  });

  it('rejects an undocumented event type', () => {
    expect(workflowEventSchema.safeParse(eventFor('run.created')).success).toBe(true);
    expect(
      workflowEventSchema.safeParse({ ...eventFor('run.created'), type: 'run.exploded' }).success,
    ).toBe(false);
  });

  it('rejects unknown envelope keys', () => {
    expect(workflowEventSchema.safeParse({ ...eventFor('run.created'), sequence: 1 }).success).toBe(
      false,
    );
  });

  it('rejects unknown payload keys', () => {
    expect(
      workflowEventSchema.safeParse({
        ...eventFor('run.completed'),
        payload: { planRevision: 2, secretNote: 'nope' },
      }).success,
    ).toBe(false);
  });

  it('rejects an undocumented actor', () => {
    expect(
      workflowEventSchema.safeParse({ ...eventFor('run.completed'), actor: 'robot' }).success,
    ).toBe(false);
  });

  it('rejects a negative revision', () => {
    expect(
      workflowEventSchema.safeParse({ ...eventFor('run.completed'), revision: -1 }).success,
    ).toBe(false);
  });

  it('rejects a malformed prevHash', () => {
    expect(
      workflowEventSchema.safeParse({
        ...eventFor('run.completed'),
        prevHash: 'XYZ',
      }).success,
    ).toBe(false);
  });

  it('treats prevHash as optional for the first journal line', () => {
    const { prevHash, ...withoutHash } = eventFor('run.completed');
    expect(prevHash).toBeUndefined();
    expect(workflowEventSchema.safeParse(withoutHash).success).toBe(true);
  });

  it('accepts a well-formed prevHash', () => {
    expect(
      workflowEventSchema.safeParse({ ...eventFor('run.completed'), prevHash: SHA256_HEX }).success,
    ).toBe(true);
  });

  it('rejects a missing payload', () => {
    const { payload, ...withoutPayload } = eventFor('run.completed');
    expect(payload).toBeDefined();
    expect(workflowEventSchema.safeParse(withoutPayload).success).toBe(false);
  });
});

describe('eventEnvelopeSchema', () => {
  it('accepts a known type with an opaque payload', () => {
    const envelope = { ...eventFor('run.completed'), payload: { anything: true } };
    const parsed = eventEnvelopeSchema.safeParse(envelope);
    expect(parsed.success).toBe(true);
  });

  it('rejects an unknown type before the payload is interpreted', () => {
    expect(
      eventEnvelopeSchema.safeParse({ ...eventFor('run.completed'), type: 'run.exploded' }).success,
    ).toBe(false);
  });

  it('still rejects envelope-level violations', () => {
    expect(
      eventEnvelopeSchema.safeParse({ ...eventFor('run.completed'), at: '2024-05-01' }).success,
    ).toBe(false);
  });
});
