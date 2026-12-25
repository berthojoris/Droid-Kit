import { z } from 'zod';

import { redactSensitiveText } from '../ask/engine.js';
import { utcTimestampSchema } from '../domain/primitives.js';

export const sessionEventRecordSchema = z.strictObject({
  eventId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128).optional(),
  kind: z.enum([
    'session-start',
    'session-end',
    'tool-call',
    'tool-result',
    'compaction',
    'permission-denied',
    'retry',
    'error',
    'usage',
  ]),
  toolId: z.string().min(1).max(128).optional(),
  callId: z.string().min(1).max(128).optional(),
  summary: z.string().max(1000).default(''),
  status: z.enum(['ok', 'error', 'denied', 'unknown']).default('ok'),
  tokensInput: z.number().int().min(0).optional(),
  tokensOutput: z.number().int().min(0).optional(),
  tokensCached: z.number().int().min(0).optional(),
  at: utcTimestampSchema,
});
export type SessionEventRecord = z.infer<typeof sessionEventRecordSchema>;

export const sessionUsageSummarySchema = z.strictObject({
  sessionCount: z.number().int().min(0),
  coverage: z.enum(['complete', 'partial', 'unknown']),
  knownInputTokens: z.number().int().min(0),
  knownOutputTokens: z.number().int().min(0),
  knownCachedTokens: z.number().int().min(0),
  missingUsageSessions: z.number().int().min(0),
  billingNote: z.literal('Usage metrics are observational counts, not billing totals.'),
});
export type SessionUsageSummary = z.infer<typeof sessionUsageSummarySchema>;

export const sessionFrictionSummarySchema = z.strictObject({
  deniedCalls: z.number().int().min(0),
  retries: z.number().int().min(0),
  errors: z.number().int().min(0),
  compactions: z.number().int().min(0),
});
export type SessionFrictionSummary = z.infer<typeof sessionFrictionSummarySchema>;

export const sanitizeSessionEvent = (raw: SessionEventRecord): SessionEventRecord => {
  const event = sessionEventRecordSchema.parse(raw);
  return {
    ...event,
    summary: redactSensitiveText(event.summary),
  };
};

export const searchSessionEvents = (
  events: readonly SessionEventRecord[],
  query: string,
  options: { readonly sessionId?: string; readonly runId?: string; readonly limit?: number } = {},
): SessionEventRecord[] => {
  const needle = query.trim().toLowerCase();
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
  const matches: SessionEventRecord[] = [];
  for (const raw of events) {
    const event = sanitizeSessionEvent(raw);
    if (options.sessionId !== undefined && event.sessionId !== options.sessionId) continue;
    if (options.runId !== undefined && event.runId !== options.runId) continue;
    if (
      needle.length > 0 &&
      !event.summary.toLowerCase().includes(needle) &&
      !(event.toolId ?? '').toLowerCase().includes(needle) &&
      !event.kind.toLowerCase().includes(needle)
    ) {
      continue;
    }
    matches.push(event);
    if (matches.length >= limit) break;
  }
  return matches;
};

/**
 * Summarizes cumulative usage per unique session. Partial or missing usage is explicitly labelled
 * rather than being coerced to zero billing totals.
 */
export const summarizeSessionUsage = (
  events: readonly SessionEventRecord[],
): SessionUsageSummary => {
  const sessions = new Set<string>();
  const latestUsageBySession = new Map<
    string,
    { input?: number; output?: number; cached?: number }
  >();

  for (const raw of events) {
    const event = sessionEventRecordSchema.parse(raw);
    sessions.add(event.sessionId);
    if (event.kind === 'usage') {
      const entry: { input?: number; output?: number; cached?: number } = {};
      if (event.tokensInput !== undefined) entry.input = event.tokensInput;
      if (event.tokensOutput !== undefined) entry.output = event.tokensOutput;
      if (event.tokensCached !== undefined) entry.cached = event.tokensCached;
      latestUsageBySession.set(event.sessionId, entry);
    }
  }

  let knownInputTokens = 0;
  let knownOutputTokens = 0;
  let knownCachedTokens = 0;
  let missingUsageSessions = 0;

  for (const sessionId of sessions) {
    const usage = latestUsageBySession.get(sessionId);
    if (
      usage === undefined ||
      (usage.input === undefined && usage.output === undefined && usage.cached === undefined)
    ) {
      missingUsageSessions += 1;
      continue;
    }
    knownInputTokens += usage.input ?? 0;
    knownOutputTokens += usage.output ?? 0;
    knownCachedTokens += usage.cached ?? 0;
  }

  const coverage: SessionUsageSummary['coverage'] =
    sessions.size === 0 || missingUsageSessions === sessions.size
      ? 'unknown'
      : missingUsageSessions > 0
        ? 'partial'
        : 'complete';

  return sessionUsageSummarySchema.parse({
    sessionCount: sessions.size,
    coverage,
    knownInputTokens,
    knownOutputTokens,
    knownCachedTokens,
    missingUsageSessions,
    billingNote: 'Usage metrics are observational counts, not billing totals.',
  });
};

export const summarizeSessionFriction = (
  events: readonly SessionEventRecord[],
): SessionFrictionSummary => {
  let deniedCalls = 0;
  let retries = 0;
  let errors = 0;
  let compactions = 0;
  for (const raw of events) {
    const event = sessionEventRecordSchema.parse(raw);
    if (event.kind === 'permission-denied' || event.status === 'denied') deniedCalls += 1;
    if (event.kind === 'retry') retries += 1;
    if (event.kind === 'error' || event.status === 'error') errors += 1;
    if (event.kind === 'compaction') compactions += 1;
  }
  return sessionFrictionSummarySchema.parse({ deniedCalls, retries, errors, compactions });
};

export const exportSanitizedSessions = (events: readonly SessionEventRecord[]): string =>
  `${JSON.stringify(
    {
      schemaVersion: 1,
      privacy: 'redacted-by-default',
      exportedCount: events.length,
      events: events.map(sanitizeSessionEvent),
    },
    null,
    2,
  )}\n`;
