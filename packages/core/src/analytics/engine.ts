import { z } from 'zod';

import { sessionEventRecordSchema, type SessionEventRecord } from '../observability/engine.js';

export const timelineSpanSchema = z.strictObject({
  callId: z.string().min(1).max(128),
  sessionId: z.string().min(1).max(128),
  toolId: z.string().min(1).max(128),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1).optional(),
  durationMs: z.number().min(0).optional(),
  status: z.enum(['matched', 'unmatched-call', 'unmatched-result']),
});
export type TimelineSpan = z.infer<typeof timelineSpanSchema>;

export const timelineReportSchema = z.strictObject({
  spans: z.array(timelineSpanSchema),
  matchedCount: z.number().int().min(0),
  unmatchedCallCount: z.number().int().min(0),
  unmatchedResultCount: z.number().int().min(0),
  unknownDurationCount: z.number().int().min(0),
  totalToolUnionMs: z.number().min(0),
  coverage: z.enum(['complete', 'partial', 'unknown']),
});
export type TimelineReport = z.infer<typeof timelineReportSchema>;

export const compareReportSchema = z.strictObject({
  comparable: z.boolean(),
  baselineCoverage: z.enum(['complete', 'partial', 'unknown']),
  candidateCoverage: z.enum(['complete', 'partial', 'unknown']),
  durationDeltaMs: z.number().optional(),
  durationRegressionRatio: z.number().optional(),
  regressed: z.boolean(),
  reason: z.string().min(1).max(300),
});
export type CompareReport = z.infer<typeof compareReportSchema>;

const mergeIntervalsMs = (intervals: readonly [number, number][]): number => {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const first = sorted[0];
  if (first === undefined) return 0;
  let curStart = first[0];
  let curEnd = first[1];
  let total = 0;
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i];
    if (next === undefined) continue;
    if (next[0] <= curEnd) {
      curEnd = Math.max(curEnd, next[1]);
    } else {
      total += Math.max(0, curEnd - curStart);
      curStart = next[0];
      curEnd = next[1];
    }
  }
  total += Math.max(0, curEnd - curStart);
  return total;
};

/**
 * Pairs tool-call and tool-result events into spans, keeping unmatched calls/results and unknown
 * durations explicit. Computes the union of matched tool intervals without double-counting overlap.
 */
export const buildSessionTimeline = (rawEvents: readonly SessionEventRecord[]): TimelineReport => {
  const events = rawEvents.map((e) => sessionEventRecordSchema.parse(e));
  const pendingCalls = new Map<string, SessionEventRecord>();
  const spans: TimelineSpan[] = [];
  const intervals: [number, number][] = [];
  let matchedCount = 0;
  let unmatchedResultCount = 0;
  let unknownDurationCount = 0;

  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  for (const event of sorted) {
    if (event.kind === 'tool-call' && event.callId !== undefined) {
      pendingCalls.set(`${event.sessionId}:${event.callId}`, event);
    } else if (event.kind === 'tool-result' && event.callId !== undefined) {
      const key = `${event.sessionId}:${event.callId}`;
      const call = pendingCalls.get(key);
      if (call === undefined) {
        unmatchedResultCount += 1;
        unknownDurationCount += 1;
        spans.push({
          callId: event.callId,
          sessionId: event.sessionId,
          toolId: event.toolId ?? 'unknown',
          startedAt: event.at,
          endedAt: event.at,
          status: 'unmatched-result',
        });
      } else {
        pendingCalls.delete(key);
        const startMs = Date.parse(call.at);
        const endMs = Date.parse(event.at);
        const validDuration =
          Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs;
        if (validDuration) {
          intervals.push([startMs, endMs]);
        } else {
          unknownDurationCount += 1;
        }
        matchedCount += 1;
        spans.push({
          callId: event.callId,
          sessionId: event.sessionId,
          toolId: call.toolId ?? event.toolId ?? 'unknown',
          startedAt: call.at,
          endedAt: event.at,
          ...(validDuration ? { durationMs: endMs - startMs } : {}),
          status: 'matched',
        });
      }
    }
  }

  let unmatchedCallCount = 0;
  for (const call of pendingCalls.values()) {
    unmatchedCallCount += 1;
    unknownDurationCount += 1;
    spans.push({
      callId: call.callId ?? 'unknown',
      sessionId: call.sessionId,
      toolId: call.toolId ?? 'unknown',
      startedAt: call.at,
      status: 'unmatched-call',
    });
  }

  const coverage: TimelineReport['coverage'] =
    spans.length === 0
      ? 'unknown'
      : unmatchedCallCount > 0 || unmatchedResultCount > 0 || unknownDurationCount > 0
        ? 'partial'
        : 'complete';

  return timelineReportSchema.parse({
    spans,
    matchedCount,
    unmatchedCallCount,
    unmatchedResultCount,
    unknownDurationCount,
    totalToolUnionMs: mergeIntervalsMs(intervals),
    coverage,
  });
};

export const compareTimelines = (
  baseline: TimelineReport,
  candidate: TimelineReport,
  maxRegressionRatio = 0.1,
): CompareReport => {
  if (baseline.coverage !== 'complete' || candidate.coverage !== 'complete') {
    return compareReportSchema.parse({
      comparable: false,
      baselineCoverage: baseline.coverage,
      candidateCoverage: candidate.coverage,
      regressed: false,
      reason: 'timelines are not comparable because at least one has partial or unknown coverage',
    });
  }
  if (baseline.totalToolUnionMs <= 0) {
    return compareReportSchema.parse({
      comparable: false,
      baselineCoverage: baseline.coverage,
      candidateCoverage: candidate.coverage,
      regressed: false,
      reason: 'baseline tool duration is zero; regression ratio is undefined',
    });
  }
  const delta = candidate.totalToolUnionMs - baseline.totalToolUnionMs;
  const ratio = delta / baseline.totalToolUnionMs;
  const regressed = ratio > maxRegressionRatio;
  return compareReportSchema.parse({
    comparable: true,
    baselineCoverage: baseline.coverage,
    candidateCoverage: candidate.coverage,
    durationDeltaMs: delta,
    durationRegressionRatio: ratio,
    regressed,
    reason: regressed
      ? `duration regressed by ${(ratio * 100).toFixed(1)}% (limit ${(maxRegressionRatio * 100).toFixed(1)}%)`
      : `duration within threshold (${(ratio * 100).toFixed(1)}%)`,
  });
};
