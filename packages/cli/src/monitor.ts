import path from 'node:path';

import {
  hudPresetSchema,
  renderHud,
  scanSupervisionRuns,
  type HudState,
  type RunStatus,
  type SupervisionRunInput,
} from '@droidkit/core';

import { emit, flagValue, hasFlag } from './args.js';
import {
  OperatorError,
  asOperatorError,
  canonicalProject,
  fail,
  listTargets,
  readGoalStatus,
  readRunStatus,
  type GoalOperatorStatus,
  type RunOperatorStatus,
} from './operator.js';
import type { CliIo } from './plan-card.js';

const STALE_AFTER_MS = 5 * 60_000;

interface ObservedRun {
  readonly runId: string;
  readonly run?: RunOperatorStatus;
  readonly goal?: GoalOperatorStatus;
  readonly problem?: string;
}

const problemOf = (error: unknown): string =>
  error instanceof OperatorError ? error.message : 'state could not be read';

/** Reads every run and attaches its newest goal; unreadable state is reported, never hidden. */
const observeRuns = async (project: string): Promise<readonly ObservedRun[]> => {
  const targets = await listTargets(project);
  const goals: GoalOperatorStatus[] = [];
  const observed: ObservedRun[] = [];
  for (const target of targets.filter((entry) => entry.kind === 'goal')) {
    try {
      goals.push(await readGoalStatus(project, target.id));
    } catch (error) {
      observed.push({ runId: target.id, problem: problemOf(error) });
    }
  }
  for (const target of targets.filter((entry) => entry.kind === 'run')) {
    const goal = goals
      .filter((entry) => entry.runId === target.id)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    try {
      const run = await readRunStatus(project, target.id);
      observed.push({ runId: target.id, run, ...(goal === undefined ? {} : { goal }) });
    } catch (error) {
      observed.push({ runId: target.id, problem: problemOf(error) });
    }
  }
  return observed;
};

const statusOf = (
  run: RunOperatorStatus,
): 'active' | 'blocked' | 'failed' | 'completed' | 'cancelled' => {
  if (run.cancel !== null) return 'cancelled';
  const status: RunStatus = run.status;
  switch (status) {
    case 'blocked':
    case 'failed':
    case 'completed':
    case 'cancelled':
      return status;
    default:
      return 'active';
  }
};

const lastActivity = (entry: ObservedRun): string =>
  [entry.run?.snapshot.generatedAt ?? '', entry.goal?.updatedAt ?? ''].sort().at(-1) ?? '';

const hudStateOf = (entry: ObservedRun | undefined, now: Date): HudState => {
  const base = {
    activeWorkers: 0,
    pendingTasks: 0,
    completedTasks: 0,
    elapsedSeconds: 0,
    observedAt: now.toISOString(),
    costCoverage: 'unknown' as const,
  };
  if (entry === undefined) return { ...base, status: 'idle', freshness: 'unknown' };
  const { run, goal } = entry;
  if (run === undefined) {
    return {
      ...base,
      runId: entry.runId,
      status: 'unknown',
      freshness: 'unknown',
      blocker: entry.problem ?? 'state could not be read',
    };
  }
  const updated = Date.parse(lastActivity(entry));
  const blocker = run.warnings[0];
  return {
    ...base,
    runId: run.runId,
    status: statusOf(run),
    phase: run.status,
    activeWorkers: run.tasks.active,
    pendingTasks: goal?.pendingTasks ?? run.tasks.pending,
    completedTasks: goal?.completedTasks ?? run.tasks.completed,
    elapsedSeconds:
      run.createdAt === undefined ? 0 : Math.max(0, (updated - Date.parse(run.createdAt)) / 1000),
    freshness: now.getTime() - updated > STALE_AFTER_MS ? 'stale' : 'fresh',
    ...(blocker === undefined ? {} : { blocker }),
  };
};

export const hudCommand = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const json = hasFlag(rest, '--json');
  const preset = hudPresetSchema.safeParse(flagValue(rest, '--preset') ?? 'focused');
  if (!preset.success) {
    return fail(
      io,
      json,
      'hud',
      new OperatorError('invalid-input', '--preset must be minimal, focused or full'),
    );
  }
  try {
    const project = await canonicalProject(
      path.resolve(flagValue(rest, '--project') ?? process.cwd()),
    );
    const observed = [...(await observeRuns(project))].sort((a, b) => {
      const active = (entry: ObservedRun): number =>
        entry.run !== undefined && statusOf(entry.run) === 'active' ? 1 : 0;
      return active(b) - active(a) || lastActivity(b).localeCompare(lastActivity(a));
    });
    const state = hudStateOf(observed[0], new Date());
    emit(
      io,
      json,
      { schemaVersion: 1, preset: preset.data, runCount: observed.length, state },
      renderHud(state, preset.data),
    );
    return 0;
  } catch (error) {
    return fail(io, json, 'hud', asOperatorError(error, 'state could not be read'));
  }
};

export const supervisionCommand = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const json = hasFlag(rest, '--json');
  try {
    const project = await canonicalProject(
      path.resolve(flagValue(rest, '--project') ?? process.cwd()),
    );
    const runs = (await observeRuns(project)).map((entry): SupervisionRunInput => {
      const { run, goal } = entry;
      return {
        runId: entry.runId,
        projectRoot: project,
        status: run === undefined ? 'unknown' : statusOf(run),
        ...(run === undefined ? {} : { phase: run.status, lastHeartbeatAt: lastActivity(entry) }),
        lockHeld: run?.lock.state === 'active',
        pendingTasks: goal?.pendingTasks ?? run?.tasks.pending ?? 0,
        summary: run?.warnings[0] ?? '',
      };
    });
    const report = scanSupervisionRuns(project, runs, { now: new Date().toISOString() });
    emit(
      io,
      json,
      report,
      [
        `dk supervision: scanned ${String(report.runCount)} run(s) in ${report.projectScope} (read-only)`,
        ...report.findings.map(
          (finding) => `[${finding.severity}] ${finding.runId} ${finding.code}: ${finding.message}`,
        ),
        '',
      ].join('\n'),
    );
    return 0;
  } catch (error) {
    return fail(io, json, 'supervision', asOperatorError(error, 'state could not be read'));
  }
};
