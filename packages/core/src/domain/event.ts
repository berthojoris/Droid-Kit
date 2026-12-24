import { z } from 'zod';

import { agentBackendSchema } from './agent.js';
import { evidenceStatusSchema } from './evidence.js';
import {
  SCHEMA_VERSION,
  absolutePathSchema,
  agentIdSchema,
  eventIdSchema,
  evidenceIdSchema,
  nonNegativeIntSchema,
  planIdSchema,
  positiveIntSchema,
  runIdSchema,
  sha256Schema,
  taskIdSchema,
  utcTimestampSchema,
} from './primitives.js';
import { runStatusSchema } from './run.js';
import { taskSchema, taskStatusSchema } from './task.js';

export const EVENT_TYPES = [
  'run.created',
  'run.transitioned',
  'plan.updated',
  'task.created',
  'task.transitioned',
  'task.leased',
  'task.reported',
  'evidence.recorded',
  'worker.started',
  'worker.stopped',
  'run.blocked',
  'run.failed',
  'run.cancelled',
  'run.completed',
] as const;
export const eventTypeSchema = z.enum(EVENT_TYPES);
export type WorkflowEventType = z.infer<typeof eventTypeSchema>;

export const EVENT_ACTORS = ['leader', 'worker', 'user', 'system'] as const;
export const eventActorSchema = z.enum(EVENT_ACTORS);
export type EventActor = z.infer<typeof eventActorSchema>;

/** Fields every journal line carries, independent of its payload. */
const eventBaseShape = {
  schemaVersion: z.literal(SCHEMA_VERSION),
  eventId: eventIdSchema,
  runId: runIdSchema,
  revision: nonNegativeIntSchema,
  at: utcTimestampSchema,
  actor: eventActorSchema,
  /** Digest of the previous journal line; absent only for the first line of a run. */
  prevHash: sha256Schema.optional(),
};

export const runCreatedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('run.created'),
  payload: z.strictObject({
    projectRoot: absolutePathSchema,
    gitCommonDir: absolutePathSchema,
    worktreePath: absolutePathSchema,
    stateRoot: absolutePathSchema,
  }),
});

export const runTransitionedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('run.transitioned'),
  payload: z.strictObject({
    from: runStatusSchema,
    to: runStatusSchema,
    reason: z.string().min(1).max(1024).optional(),
  }),
});

export const planUpdatedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('plan.updated'),
  payload: z.strictObject({
    planId: planIdSchema,
    planRevision: nonNegativeIntSchema,
    planSha256: sha256Schema,
  }),
});

export const taskCreatedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('task.created'),
  payload: z.strictObject({ task: taskSchema }),
});

export const taskTransitionedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('task.transitioned'),
  payload: z.strictObject({
    taskId: taskIdSchema,
    from: taskStatusSchema,
    to: taskStatusSchema,
    attempt: nonNegativeIntSchema.optional(),
    reason: z.string().min(1).max(1024).optional(),
  }),
});

export const taskLeasedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('task.leased'),
  payload: z.strictObject({
    taskId: taskIdSchema,
    owner: agentIdSchema,
    fencingToken: positiveIntSchema,
    expiresAt: utcTimestampSchema,
  }),
});

export const taskReportedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('task.reported'),
  payload: z.strictObject({
    taskId: taskIdSchema,
    agentId: agentIdSchema,
    evidenceIds: z.array(evidenceIdSchema).max(256),
  }),
});

export const evidenceRecordedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('evidence.recorded'),
  payload: z.strictObject({
    evidenceId: evidenceIdSchema,
    taskId: taskIdSchema.optional(),
    status: evidenceStatusSchema,
  }),
});

export const workerStartedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('worker.started'),
  payload: z.strictObject({
    agentId: agentIdSchema,
    taskId: taskIdSchema,
    backend: agentBackendSchema,
  }),
});

export const workerStoppedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('worker.stopped'),
  payload: z.strictObject({
    agentId: agentIdSchema,
    reason: z.string().min(1).max(1024).optional(),
  }),
});

export const runBlockedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('run.blocked'),
  payload: z.strictObject({
    reason: z.string().min(1).max(1024),
    blockedByTaskId: taskIdSchema.optional(),
  }),
});

export const runFailedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('run.failed'),
  payload: z.strictObject({
    reason: z.string().min(1).max(1024),
    phase: runStatusSchema.optional(),
  }),
});

export const runCancelledEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('run.cancelled'),
  payload: z.strictObject({ reason: z.string().min(1).max(1024).optional() }),
});

export const runCompletedEventSchema = z.strictObject({
  ...eventBaseShape,
  type: z.literal('run.completed'),
  payload: z.strictObject({ planRevision: nonNegativeIntSchema }),
});

/**
 * Canonical journal event. The union discriminates on `type`, so a payload that belongs to a
 * different event type is rejected rather than accepted as loosely-typed data.
 */
export const workflowEventSchema = z.discriminatedUnion('type', [
  runCreatedEventSchema,
  runTransitionedEventSchema,
  planUpdatedEventSchema,
  taskCreatedEventSchema,
  taskTransitionedEventSchema,
  taskLeasedEventSchema,
  taskReportedEventSchema,
  evidenceRecordedEventSchema,
  workerStartedEventSchema,
  workerStoppedEventSchema,
  runBlockedEventSchema,
  runFailedEventSchema,
  runCancelledEventSchema,
  runCompletedEventSchema,
]);
export type WorkflowEvent = z.infer<typeof workflowEventSchema>;

/** Envelope-only view used to route a journal line before its payload is interpreted. */
export const eventEnvelopeSchema = z.strictObject({
  ...eventBaseShape,
  type: eventTypeSchema,
  payload: z.unknown(),
});
export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;
