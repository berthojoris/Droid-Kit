import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  agentBackendSchema,
  agentIdSchema,
  agentStatusSchema,
  autonomySchema,
  effortSchema,
  evidenceIdSchema,
  evidenceStatusSchema,
  positiveIntSchema,
  runIdSchema,
  sessionRefSchema,
  taskIdSchema,
  taskLeaseSchema,
  toolNameSchema,
  utcTimestampSchema,
} from '../domain/index.js';
import { FAILURE_CLASSES, findNativeUnsafeTool } from '../policy/index.js';
import { nativeTaskRefSchema } from '../ports/index.js';

export const WORKER_LANES = ['engine', 'native-task'] as const;
export const workerLaneSchema = z.enum(WORKER_LANES);
export type WorkerLane = z.infer<typeof workerLaneSchema>;

/**
 * Terminal worker outcome. Deliberately narrower than `AgentStatus`: a failed worker record is
 * stored as `stopped` with a failure class, while `failed` remains the caller-facing outcome.
 */
export const WORKER_OUTCOMES = ['reported', 'failed', 'stopped', 'stale'] as const;
export const workerOutcomeSchema = z.enum(WORKER_OUTCOMES);
export type WorkerOutcomeStatus = z.infer<typeof workerOutcomeSchema>;

const allowedToolsSchema = z
  .array(toolNameSchema)
  .max(128)
  .refine((tools) => new Set(tools).size === tools.length, {
    error: 'allowedTools must be unique',
  });

/**
 * Caller-supplied launch data for one lane. Task-derived role and task id are added by the runtime
 * rather than being repeated in the plan. A native Task cannot select a model, autonomy or effort
 * and admits only the fixed read-only tool baseline, so those combinations are rejected instead of
 * being silently ignored by the bridge.
 */
export const workerPlanSchema = z
  .strictObject({
    lane: workerLaneSchema,
    cwd: absolutePathSchema,
    allowedTools: allowedToolsSchema,
    modelId: z.string().min(1).max(128).optional(),
    autonomy: autonomySchema.optional(),
    effort: effortSchema.optional(),
    timeoutMs: positiveIntSchema.max(2_147_483_647),
    promptRef: z.string().min(1).max(512),
  })
  .superRefine((plan, context) => {
    if (plan.lane !== 'native-task') return;
    if (plan.modelId !== undefined || plan.autonomy !== undefined || plan.effort !== undefined) {
      context.addIssue({
        code: 'custom',
        message: 'a native Task does not accept model, autonomy or effort settings',
        path: ['lane'],
      });
    }
    const unsafeTool = findNativeUnsafeTool(plan.allowedTools);
    if (unsafeTool !== undefined) {
      context.addIssue({
        code: 'custom',
        message: `a native Task plan cannot request ${unsafeTool}`,
        path: ['allowedTools'],
      });
    }
  });
export type WorkerPlan = z.infer<typeof workerPlanSchema>;

export const workerHandleSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('engine'),
    session: sessionRefSchema,
  }),
  z.strictObject({
    kind: z.literal('native-task'),
    task: nativeTaskRefSchema,
  }),
]);
export type WorkerHandle = z.infer<typeof workerHandleSchema>;

export const workerLeaseSchema = taskLeaseSchema.omit({ owner: true });
export type WorkerLease = z.infer<typeof workerLeaseSchema>;

export const workerReportSchema = z.strictObject({
  status: evidenceStatusSchema,
  evidenceIds: z.array(evidenceIdSchema).max(256),
  summary: z.string().max(500).optional(),
  at: utcTimestampSchema,
});
export type WorkerReport = z.infer<typeof workerReportSchema>;

export const workerFailureSchema = z.strictObject({
  failure: z.enum(FAILURE_CLASSES),
  reason: z.string().min(1).max(500),
  at: utcTimestampSchema,
});
export type WorkerFailure = z.infer<typeof workerFailureSchema>;

const ACTIVE_WORKER_STATUSES = ['started', 'working', 'reported'] as const;
/** Terminal worker statuses shared by record validation and restart inspection. */
export const WORKER_ENDED_STATUSES = ['stopped', 'stale', 'orphaned'] as const;

/** Sanitized, prompt-free view of one worker for state, status and restart inspection. */
export const workerRecordSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    runtimeId: agentIdSchema,
    workerId: agentIdSchema,
    runId: runIdSchema,
    taskId: taskIdSchema,
    lane: workerLaneSchema,
    backend: agentBackendSchema,
    status: agentStatusSchema,
    lease: workerLeaseSchema.optional(),
    handle: workerHandleSchema.optional(),
    createdAt: utcTimestampSchema,
    updatedAt: utcTimestampSchema,
    startedAt: utcTimestampSchema.optional(),
    endedAt: utcTimestampSchema.optional(),
    lastHeartbeatAt: utcTimestampSchema.optional(),
    report: workerReportSchema.optional(),
    failure: workerFailureSchema.optional(),
  })
  .superRefine((record, context) => {
    const issue = (message: string, path: PropertyKey[]): void => {
      context.addIssue({ code: 'custom', message, path });
    };
    if (record.lane === 'native-task' && record.backend !== 'native-task') {
      issue('a native Task worker must use the native-task backend', ['backend']);
    }
    if (record.lane === 'engine' && record.backend === 'native-task') {
      issue('an engine worker must use an engine backend', ['backend']);
    }
    if (record.handle !== undefined) {
      if (record.lane === 'engine' && record.handle.kind !== 'engine') {
        issue('an engine worker must carry an engine handle', ['handle']);
      }
      if (record.lane === 'native-task' && record.handle.kind !== 'native-task') {
        issue('a native Task worker must carry a native Task handle', ['handle']);
      }
      if (record.handle.kind === 'engine' && record.handle.session.backend !== record.backend) {
        issue('the engine session backend must match the worker backend', ['handle']);
      }
      if (record.handle.kind === 'native-task') {
        if (record.handle.task.runId !== record.runId) {
          issue('the native Task handle must belong to the same run', ['handle']);
        }
        if (record.handle.task.taskId !== record.taskId) {
          issue('the native Task handle must belong to the same task', ['handle']);
        }
      }
    }
    if (record.status === 'created' && record.startedAt !== undefined) {
      issue('a created worker must not have started', ['startedAt']);
    }
    if (
      (ACTIVE_WORKER_STATUSES as readonly string[]).includes(record.status) &&
      record.startedAt === undefined
    ) {
      issue('a started, working or reported worker must carry startedAt', ['startedAt']);
    }
    if (
      (WORKER_ENDED_STATUSES as readonly string[]).includes(record.status) &&
      record.endedAt === undefined
    ) {
      issue('a stopped, stale or orphaned worker must carry endedAt', ['endedAt']);
    }
    if (Date.parse(record.updatedAt) < Date.parse(record.createdAt)) {
      issue('updatedAt must not precede createdAt', ['updatedAt']);
    }
    if (
      record.startedAt !== undefined &&
      Date.parse(record.startedAt) < Date.parse(record.createdAt)
    ) {
      issue('startedAt must not precede createdAt', ['startedAt']);
    }
    if (record.endedAt !== undefined) {
      const baseline = record.startedAt ?? record.createdAt;
      if (Date.parse(record.endedAt) < Date.parse(baseline)) {
        issue('endedAt must not precede the worker start', ['endedAt']);
      }
    }
  });
export type WorkerRecord = z.infer<typeof workerRecordSchema>;

export const workerOutcomeResultSchema = z.strictObject({
  workerId: agentIdSchema,
  taskId: taskIdSchema,
  status: workerOutcomeSchema,
  failure: z.enum(FAILURE_CLASSES).optional(),
  reason: z.string().min(1).max(500).optional(),
  retry: z.boolean().optional(),
  /** False when the terminal mailbox message could not be recorded (mailbox saturated). */
  mailboxRecorded: z.boolean(),
});
export type WorkerOutcome = z.infer<typeof workerOutcomeResultSchema>;

export const mailboxParticipantSchema = z.union([z.literal('leader'), agentIdSchema]);
export type MailboxParticipant = z.infer<typeof mailboxParticipantSchema>;

const mailboxBaseShape = {
  schemaVersion: z.literal(SCHEMA_VERSION),
  messageId: z.uuid(),
  runId: runIdSchema,
  sequence: z.int().positive(),
  at: utcTimestampSchema,
  from: mailboxParticipantSchema,
  to: mailboxParticipantSchema,
};

export const mailboxAssignSchema = z.strictObject({
  ...mailboxBaseShape,
  type: z.literal('assign'),
  workerId: agentIdSchema,
  taskId: taskIdSchema,
  lane: workerLaneSchema,
  fencingToken: positiveIntSchema,
});

export const mailboxAckSchema = z.strictObject({
  ...mailboxBaseShape,
  type: z.literal('ack'),
  workerId: agentIdSchema,
  taskId: taskIdSchema,
  fencingToken: positiveIntSchema,
});

export const mailboxHeartbeatSchema = z.strictObject({
  ...mailboxBaseShape,
  type: z.literal('heartbeat'),
  workerId: agentIdSchema,
  taskId: taskIdSchema,
  fencingToken: positiveIntSchema,
  expiresAt: utcTimestampSchema,
});

export const mailboxReportSchema = z.strictObject({
  ...mailboxBaseShape,
  type: z.literal('report'),
  workerId: agentIdSchema,
  taskId: taskIdSchema,
  status: evidenceStatusSchema,
  evidenceIds: z.array(evidenceIdSchema).max(256),
  summary: z.string().max(500).optional(),
});

export const mailboxBlockSchema = z.strictObject({
  ...mailboxBaseShape,
  type: z.literal('block'),
  workerId: agentIdSchema,
  taskId: taskIdSchema,
  failure: z.enum(FAILURE_CLASSES),
  reason: z.string().min(1).max(500),
});

export const mailboxStopSchema = z.strictObject({
  ...mailboxBaseShape,
  type: z.literal('stop'),
  workerId: agentIdSchema,
  reason: z.string().min(1).max(500),
});

export const mailboxMessageSchema = z.discriminatedUnion('type', [
  mailboxAssignSchema,
  mailboxAckSchema,
  mailboxHeartbeatSchema,
  mailboxReportSchema,
  mailboxBlockSchema,
  mailboxStopSchema,
]);
export type MailboxMessage = z.infer<typeof mailboxMessageSchema>;
export type MailboxMessageType = MailboxMessage['type'];

type MailboxDraftKey = 'schemaVersion' | 'runId' | 'sequence' | 'messageId' | 'at';
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type MailboxMessageDraft = DistributiveOmit<MailboxMessage, MailboxDraftKey> & {
  readonly messageId?: string;
  readonly at?: string;
};

export const mailboxStateSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  runId: runIdSchema,
  messages: z.array(mailboxMessageSchema).max(4096),
  acked: z.array(z.uuid()).max(4096),
});
export type MailboxState = z.infer<typeof mailboxStateSchema>;
