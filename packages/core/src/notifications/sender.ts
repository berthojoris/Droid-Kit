import { redactSensitiveText } from '../ask/engine.js';

import {
  evaluateNotificationDelivery,
  type NotificationConfig,
  type NotificationDeliveryEvent,
} from './engine.js';

export interface NotificationDeliveryResult {
  readonly delivered: boolean;
  readonly status:
    | 'delivered'
    | 'ready'
    | 'disabled'
    | 'duplicate'
    | 'rate-limited'
    | 'missing-secret-ref'
    | 'missing-env-value'
    | 'unsupported-channel'
    | 'failed';
  readonly attempts: number;
  readonly httpStatus?: number;
  readonly message: string;
}

export interface NotificationSenderDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchFn?: typeof fetch;
  readonly nowMs?: () => number;
}

const buildWebhookPayload = (
  channel: NotificationConfig['channel'],
  event: NotificationDeliveryEvent,
  safeSummary: string,
): Record<string, unknown> => {
  const text = `[DroidKit] ${event.kind} (${event.runId}): ${safeSummary}`;
  if (channel === 'discord') return { content: text };
  if (channel === 'slack') return { text };
  return {
    eventId: event.eventId,
    runId: event.runId,
    kind: event.kind,
    summary: safeSummary,
    at: event.at,
    text,
  };
};

/**
 * Live opt-in notification sender for webhook, Discord, Slack, OpenClaw and Clawdbot channels.
 * Reads the destination URL solely from `env[config.secretEnvRef]`, never logs raw URLs or keys,
 * enforces timeout + bounded retry and deduplicates via `evaluateNotificationDelivery`.
 */
export const sendNotification = async (
  config: NotificationConfig,
  event: NotificationDeliveryEvent,
  state: {
    readonly seenEventIds: ReadonlySet<string>;
    readonly recentDeliveryTimestampsMs: readonly number[];
  },
  deps: NotificationSenderDeps & {
    /** Validates configuration and the environment value without any network request. */
    readonly dryRun?: boolean;
  } = {},
): Promise<NotificationDeliveryResult> => {
  const nowMs = (deps.nowMs ?? Date.now)();
  const decision = evaluateNotificationDelivery(config, event, {
    seenEventIds: state.seenEventIds,
    recentDeliveryTimestampsMs: state.recentDeliveryTimestampsMs,
    nowMs,
  });

  if (!decision.deliver) {
    return {
      delivered: false,
      status: decision.status === 'ready' ? 'failed' : decision.status,
      attempts: 0,
      message: decision.reason,
    };
  }

  if (config.channel === 'custom-command' || config.channel === 'telegram') {
    return {
      delivered: false,
      status: 'unsupported-channel',
      attempts: 0,
      message: `channel "${config.channel}" requires an explicit channel adapter`,
    };
  }

  const env = deps.env ?? process.env;
  const secretRef = config.secretEnvRef;
  const destinationUrl = secretRef !== undefined ? env[secretRef] : undefined;
  if (destinationUrl === undefined || destinationUrl.trim().length === 0) {
    return {
      delivered: false,
      status: 'missing-env-value',
      attempts: 0,
      message: `environment variable ${secretRef ?? '(unset)'} is not set`,
    };
  }

  if (deps.dryRun === true) {
    return {
      delivered: false,
      status: 'ready',
      attempts: 0,
      message: `configuration is valid and ${secretRef ?? ''} is set; nothing was sent`,
    };
  }

  const fetchImpl = deps.fetchFn ?? fetch;
  const body = JSON.stringify(
    buildWebhookPayload(config.channel, event, decision.sanitizedSummary),
  );
  const maxAttempts = Math.min(Math.max(config.maxRetries + 1, 1), 6);
  let lastStatus: number | undefined;
  let lastError = 'delivery failed';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetchImpl(destinationUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      lastStatus = response.status;
      if (response.ok) {
        return {
          delivered: true,
          status: 'delivered',
          attempts: attempt,
          httpStatus: response.status,
          message: `delivered to ${config.channel} on attempt ${String(attempt)}`,
        };
      }
      lastError = `HTTP ${String(response.status)}`;
    } catch (error) {
      lastError = redactSensitiveText(error instanceof Error ? error.message : String(error)).slice(
        0,
        200,
      );
    }
  }

  return {
    delivered: false,
    status: 'failed',
    attempts: maxAttempts,
    ...(lastStatus !== undefined ? { httpStatus: lastStatus } : {}),
    message: `delivery to ${config.channel} failed after ${String(maxAttempts)} attempt(s): ${lastError}`,
  };
};
