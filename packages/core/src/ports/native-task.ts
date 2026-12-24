import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  agentRoleSchema,
  evidenceIdSchema,
  evidenceStatusSchema,
  positiveIntSchema,
  runIdSchema,
  taskIdSchema,
  toolNameSchema,
  utcTimestampSchema,
} from '../domain/index.js';
import { findNativeUnsafeTool } from '../policy/index.js';

/**
 * Bridge to the host's native Task tool. Droid exposes Task to a model session, not to a Node
 * process, so the production implementation is a leader-side request/result adapter (T033).
 * This port is OMD's own contract and makes no claim about a Droid wire API.
 */
export interface NativeTaskPort {
  launch(spec: NativeTaskSpec, signal: AbortSignal): Promise<NativeTaskRef>;
  events(ref: NativeTaskRef, signal: AbortSignal): AsyncIterable<NativeTaskEvent>;
  stop(ref: NativeTaskRef): Promise<void>;
}

/** Read-only request handed to the host native Task bridge. */
export const nativeTaskSpecSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    runId: runIdSchema,
    taskId: taskIdSchema,
    role: agentRoleSchema,
    cwd: absolutePathSchema,
    allowedTools: z
      .array(toolNameSchema)
      .max(128)
      .refine((tools) => new Set(tools).size === tools.length, {
        error: 'allowedTools must be unique',
      }),
    timeoutMs: positiveIntSchema,
    promptRef: z.string().min(1).max(512),
    /** Explicit marker for the host bridge; lane selection and the tool baseline enforce it too. */
    policy: z.literal('read-only'),
  })
  .superRefine((spec, context) => {
    const unsafeTool = findNativeUnsafeTool(spec.allowedTools);
    if (unsafeTool !== undefined) {
      context.addIssue({
        code: 'custom',
        message: `a native Task must not request ${unsafeTool}`,
        path: ['allowedTools'],
      });
    }
  });
export type NativeTaskSpec = z.infer<typeof nativeTaskSpecSchema>;

/** Opaque host reference returned by the native Task bridge. */
export const nativeTaskRefSchema = z.strictObject({
  id: z.string().min(1).max(256),
  runId: runIdSchema,
  taskId: taskIdSchema,
  backend: z.literal('native-task'),
});
export type NativeTaskRef = z.infer<typeof nativeTaskRefSchema>;

const nativeTaskEventBaseShape = {
  schemaVersion: z.literal(SCHEMA_VERSION),
  eventId: z.uuid(),
  at: utcTimestampSchema,
};

export const nativeTaskEventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...nativeTaskEventBaseShape,
    type: z.literal('status'),
    status: z.enum(['started', 'working']),
  }),
  z.strictObject({
    ...nativeTaskEventBaseShape,
    type: z.literal('result'),
    status: evidenceStatusSchema,
    summary: z.string().max(4096).optional(),
    evidenceIds: z.array(evidenceIdSchema).max(256).default([]),
  }),
  z.strictObject({
    ...nativeTaskEventBaseShape,
    type: z.literal('error'),
    code: z.string().min(1).max(128),
    message: z.string().min(1).max(4096),
    retryable: z.boolean(),
  }),
]);
export type NativeTaskEvent = z.infer<typeof nativeTaskEventSchema>;
