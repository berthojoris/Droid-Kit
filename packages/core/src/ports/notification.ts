import { z } from 'zod';

import {
  SCHEMA_VERSION,
  opaqueIdSchema,
  runIdSchema,
  utcTimestampSchema,
} from '../domain/index.js';

export const NOTIFICATION_KINDS = [
  'run.blocked',
  'run.completed',
  'run.failed',
  'approval-needed',
  'test',
] as const;
export const notificationKindSchema = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

export const notificationEventSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  notificationId: opaqueIdSchema,
  runId: runIdSchema,
  kind: notificationKindSchema,
  createdAt: utcTimestampSchema,
  title: z.string().min(1).max(200),
  /** Caller-supplied text must already be redacted; adapters do not send prompts or logs. */
  body: z.string().max(4000),
});
export type NotificationEvent = z.infer<typeof notificationEventSchema>;

export const notificationDeliverySchema = z.strictObject({
  delivered: z.boolean(),
  attemptedAt: utcTimestampSchema,
  reason: z.string().max(256).optional(),
});
export type NotificationDelivery = z.infer<typeof notificationDeliverySchema>;

export interface NotificationPort {
  readonly enabled: boolean;
  send(event: NotificationEvent, signal?: AbortSignal): Promise<NotificationDelivery>;
}
