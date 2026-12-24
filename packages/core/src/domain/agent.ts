import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  agentIdSchema,
  agentRoleSchema,
  autonomySchema,
  effortSchema,
  positiveIntSchema,
  runIdSchema,
  taskIdSchema,
  toolNameSchema,
  utcTimestampSchema,
} from './primitives.js';

export const AGENT_BACKENDS = ['sdk', 'exec', 'native-task'] as const;
export const agentBackendSchema = z.enum(AGENT_BACKENDS);
export type AgentBackend = z.infer<typeof agentBackendSchema>;

/** A native Task has no resumable engine session, so only engine backends appear here. */
export const SESSION_BACKENDS = ['sdk', 'exec'] as const;
export const sessionBackendSchema = z.enum(SESSION_BACKENDS);
export type SessionBackend = z.infer<typeof sessionBackendSchema>;

export const AGENT_STATUSES = [
  'created',
  'started',
  'working',
  'reported',
  'stopped',
  'stale',
  'orphaned',
] as const;
export const agentStatusSchema = z.enum(AGENT_STATUSES);
export type AgentStatus = z.infer<typeof agentStatusSchema>;

export const sessionRefSchema = z.strictObject({
  id: z.string().min(1).max(256),
  backend: sessionBackendSchema,
});
export type SessionRef = z.infer<typeof sessionRefSchema>;

/**
 * Runtime contract for one worker launch. Not persisted: the sanitized on-disk form is
 * `AgentRecord`, and credentials stay with the native Droid auth layer.
 */
export const agentSpecSchema = z
  .strictObject({
    role: agentRoleSchema,
    cwd: absolutePathSchema,
    allowedTools: z.array(toolNameSchema).max(128),
    modelId: z.string().min(1).max(128).optional(),
    autonomy: autonomySchema.optional(),
    effort: effortSchema.optional(),
    timeoutMs: positiveIntSchema,
    taskId: taskIdSchema,
    promptRef: z.string().min(1).max(512),
  })
  .refine((spec) => new Set(spec.allowedTools).size === spec.allowedTools.length, {
    error: 'allowedTools must be unique',
    path: ['allowedTools'],
  });
export type AgentSpec = z.infer<typeof agentSpecSchema>;

const agentRecordBaseSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  agentId: agentIdSchema,
  runId: runIdSchema,
  taskId: taskIdSchema,
  backend: agentBackendSchema,
  sessionRef: sessionRefSchema,
  status: agentStatusSchema,
  startedAt: utcTimestampSchema,
  endedAt: utcTimestampSchema.optional(),
});

export const agentRecordSchema = agentRecordBaseSchema.refine(
  (record) =>
    record.endedAt === undefined || Date.parse(record.endedAt) >= Date.parse(record.startedAt),
  { error: 'endedAt must not precede startedAt', path: ['endedAt'] },
);
export type AgentRecord = z.infer<typeof agentRecordSchema>;
