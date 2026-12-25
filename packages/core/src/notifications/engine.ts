import { z } from 'zod';

import { redactSensitiveText } from '../ask/engine.js';
import { utcTimestampSchema } from '../domain/primitives.js';

export const notificationChannelSchema = z.enum([
  'webhook',
  'discord',
  'telegram',
  'slack',
  'openclaw',
  'clawdbot',
  'custom-command',
]);
export type NotificationChannel = z.infer<typeof notificationChannelSchema>;

export const notificationConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
  channel: notificationChannelSchema,
  /** Environment variable name holding the destination URL or token; never store raw secrets here. */
  secretEnvRef: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*$/, 'secretEnvRef must be an uppercase env var name')
    .optional(),
  maxRetries: z.number().int().min(0).max(5).default(2),
  timeoutMs: z.number().int().min(500).max(30_000).default(5_000),
  rateLimitPerMinute: z.number().int().min(1).max(60).default(10),
});
export type NotificationConfig = z.infer<typeof notificationConfigSchema>;

export const notificationDeliveryEventSchema = z.strictObject({
  eventId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
  kind: z.enum(['run-completed', 'run-blocked', 'run-failed', 'run-cancelled', 'test-delivery']),
  summary: z.string().min(1).max(500),
  at: utcTimestampSchema,
});
export type NotificationDeliveryEvent = z.infer<typeof notificationDeliveryEventSchema>;

export const notificationDecisionSchema = z.strictObject({
  deliver: z.boolean(),
  status: z.enum(['ready', 'disabled', 'duplicate', 'rate-limited', 'missing-secret-ref']),
  sanitizedSummary: z.string(),
  reason: z.string(),
});
export type NotificationDecision = z.infer<typeof notificationDecisionSchema>;

/**
 * Pure notification gateway guard: disabled by default, requires env var secret reference (never
 * raw token), deduplicates by eventId, enforces per-minute rate limit and redacts secrets.
 */
export const evaluateNotificationDelivery = (
  rawConfig: NotificationConfig,
  rawEvent: NotificationDeliveryEvent,
  state: {
    readonly seenEventIds: ReadonlySet<string>;
    readonly recentDeliveryTimestampsMs: readonly number[];
    readonly nowMs: number;
  },
): NotificationDecision => {
  const config = notificationConfigSchema.parse(rawConfig);
  const event = notificationDeliveryEventSchema.parse(rawEvent);
  const sanitizedSummary = redactSensitiveText(event.summary);

  if (!config.enabled) {
    return notificationDecisionSchema.parse({
      deliver: false,
      status: 'disabled',
      sanitizedSummary,
      reason: 'notifications are disabled by default; enable explicitly in .dk/settings.json',
    });
  }

  if (state.seenEventIds.has(event.eventId)) {
    return notificationDecisionSchema.parse({
      deliver: false,
      status: 'duplicate',
      sanitizedSummary,
      reason: `event ${event.eventId} was already delivered`,
    });
  }

  const windowStart = state.nowMs - 60_000;
  const recentCount = state.recentDeliveryTimestampsMs.filter((ts) => ts >= windowStart).length;
  if (recentCount >= config.rateLimitPerMinute) {
    return notificationDecisionSchema.parse({
      deliver: false,
      status: 'rate-limited',
      sanitizedSummary,
      reason: `rate limit of ${String(config.rateLimitPerMinute)} notifications/minute reached`,
    });
  }

  if (config.channel !== 'custom-command' && config.secretEnvRef === undefined) {
    return notificationDecisionSchema.parse({
      deliver: false,
      status: 'missing-secret-ref',
      sanitizedSummary,
      reason: `channel ${config.channel} requires secretEnvRef pointing to an environment variable`,
    });
  }

  return notificationDecisionSchema.parse({
    deliver: true,
    status: 'ready',
    sanitizedSummary,
    reason: `ready to deliver to ${config.channel} with maxRetries=${String(config.maxRetries)}`,
  });
};

export const configureNotificationsSkillMarkdown = (): string => `---
name: dk-configure-notifications
description: Configure optional, redacted DroidKit notifications for webhook, Discord, Telegram, Slack, OpenClaw, Clawdbot or custom argv commands.
user-invocable: true
allowed-tools:
  - Read
  - Execute
---

# DroidKit Notifications

Notifications are disabled by default. Only reference secrets via environment variable names
(\`secretEnvRef\`), never store raw webhooks or tokens in config files. Delivery always deduplicates
by \`eventId\`, enforces rate limits and redacts sensitive fields.

\`node "\${DROID_PLUGIN_ROOT}/runtime/dk.mjs" notifications\` checks a channel without sending. Add \`--send\` only when the
user asks for a test message, because it is delivered for real.

Arguments: $ARGUMENTS
`;

export const CONFIGURE_NOTIFICATIONS_COMMAND_MARKDOWN = `---
description: Configure, test or disable opt-in DroidKit notifications
---

Load the \`dk-configure-notifications\` skill for: $ARGUMENTS
`;
