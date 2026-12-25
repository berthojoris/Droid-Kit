import { z } from 'zod';

import { redactSensitiveText } from '../ask/engine.js';
import { utcTimestampSchema } from '../domain/primitives.js';

export const supervisionRunInputSchema = z.strictObject({
  runId: z.string().min(1).max(128),
  projectRoot: z.string().min(1).max(512),
  status: z.enum(['active', 'blocked', 'failed', 'completed', 'cancelled', 'unknown']),
  phase: z.string().min(1).max(64).optional(),
  lastHeartbeatAt: utcTimestampSchema.optional(),
  lockHeld: z.boolean().default(false),
  pendingTasks: z.number().int().min(0).default(0),
  summary: z.string().max(500).default(''),
});
export type SupervisionRunInput = z.infer<typeof supervisionRunInputSchema>;

export const supervisionFindingSchema = z.strictObject({
  runId: z.string().min(1).max(128),
  severity: z.enum(['info', 'warning', 'blocker']),
  code: z.enum(['stale-heartbeat', 'blocked-run', 'failed-run', 'active-ok', 'unknown-state']),
  message: z.string().min(1).max(500),
});
export type SupervisionFinding = z.infer<typeof supervisionFindingSchema>;

export const supervisionReportSchema = z.strictObject({
  scannedAt: utcTimestampSchema,
  projectScope: z.string().min(1).max(512),
  runCount: z.number().int().min(0),
  findings: z.array(supervisionFindingSchema),
  readOnly: z.literal(true),
  autoPublished: z.literal(false),
});
export type SupervisionReport = z.infer<typeof supervisionReportSchema>;

/**
 * Performs a read-only supervision scan scoped strictly to `projectScope`. Cross-project entries
 * are excluded so content never leaks across repositories, and nothing is auto-published.
 */
export const scanSupervisionRuns = (
  projectScope: string,
  runs: readonly SupervisionRunInput[],
  options: { readonly now: string; readonly staleThresholdMs?: number },
): SupervisionReport => {
  const staleMs = options.staleThresholdMs ?? 5 * 60_000;
  const nowMs = Date.parse(options.now);
  const normalizedScope = projectScope.replaceAll('\\', '/').toLowerCase();
  const findings: SupervisionFinding[] = [];
  let runCount = 0;

  for (const raw of runs) {
    const run = supervisionRunInputSchema.parse(raw);
    const runRoot = run.projectRoot.replaceAll('\\', '/').toLowerCase();
    if (runRoot !== normalizedScope) continue;
    runCount += 1;

    const safeSummary = redactSensitiveText(run.summary);
    if (run.status === 'blocked') {
      findings.push({
        runId: run.runId,
        severity: 'blocker',
        code: 'blocked-run',
        message: safeSummary || 'run is blocked and requires operator review',
      });
    } else if (run.status === 'failed') {
      findings.push({
        runId: run.runId,
        severity: 'blocker',
        code: 'failed-run',
        message: safeSummary || 'run failed; inspect evidence before rerun',
      });
    } else if (run.status === 'unknown') {
      findings.push({
        runId: run.runId,
        severity: 'warning',
        code: 'unknown-state',
        message: 'run state could not be verified',
      });
    } else if (run.status === 'active') {
      const hb = run.lastHeartbeatAt !== undefined ? Date.parse(run.lastHeartbeatAt) : NaN;
      if (!Number.isFinite(hb) || nowMs - hb > staleMs) {
        findings.push({
          runId: run.runId,
          severity: 'warning',
          code: 'stale-heartbeat',
          message: 'active run heartbeat is missing or stale; verify owner before resume',
        });
      } else {
        findings.push({
          runId: run.runId,
          severity: 'info',
          code: 'active-ok',
          message: `active in phase ${run.phase ?? 'unknown'} (${String(run.pendingTasks)} pending)`,
        });
      }
    }
  }

  return supervisionReportSchema.parse({
    scannedAt: options.now,
    projectScope,
    runCount,
    findings,
    readOnly: true,
    autoPublished: false,
  });
};
