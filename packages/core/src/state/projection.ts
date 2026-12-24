import { z } from 'zod';

import {
  absolutePathSchema,
  agentBackendSchema,
  agentIdSchema,
  agentStatusSchema,
  nonNegativeIntSchema,
  runIdSchema,
  runStatusSchema,
  taskIdSchema,
  taskSchema,
  utcTimestampSchema,
  type Sha256,
  type Task,
  type WorkflowEvent,
} from '../domain/index.js';

import { eventContentHash } from './canonical.js';
import { JournalError } from './errors.js';

/**
 * Run view carried by the projection. Journal events do not republish the whole run document, so
 * this view only exposes what the envelope states: identity, last status, plan revision and the
 * paths captured by `run.created`.
 */
export const projectedRunSchema = z.strictObject({
  id: runIdSchema,
  status: runStatusSchema,
  planRevision: nonNegativeIntSchema,
  projectRoot: absolutePathSchema.optional(),
  gitCommonDir: absolutePathSchema.optional(),
  worktreePath: absolutePathSchema.optional(),
  stateRoot: absolutePathSchema.optional(),
  createdAt: utcTimestampSchema.optional(),
  updatedAt: utcTimestampSchema.optional(),
});
export type ProjectedRun = z.infer<typeof projectedRunSchema>;

export const projectedAgentSchema = z.strictObject({
  agentId: agentIdSchema,
  taskId: taskIdSchema.optional(),
  backend: agentBackendSchema.optional(),
  status: agentStatusSchema,
  startedAt: utcTimestampSchema.optional(),
  stoppedAt: utcTimestampSchema.optional(),
});
export type ProjectedAgent = z.infer<typeof projectedAgentSchema>;

export interface RunProjection {
  /** Null before the first event; the envelope carries the run identity from then on. */
  readonly runId: string | null;
  readonly revision: number;
  readonly lastEventHash: Sha256 | undefined;
  readonly run: ProjectedRun | null;
  readonly tasks: readonly Task[];
  readonly evidenceIds: readonly string[];
  readonly agents: readonly ProjectedAgent[];
  readonly agentIds: readonly string[];
  readonly planRevision: number;
}

const withPatch = (
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> => {
  const candidate: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) candidate[key] = value;
  return candidate;
};

/**
 * Applies journal events in order to a deterministic view. This is a data projection only: it
 * records the status each event names without judging whether the transition is legal, which the
 * workflow state machine owns.
 */
export const projectEvents = (events: readonly WorkflowEvent[]): RunProjection => {
  const tasks = new Map<string, Task>();
  const agents = new Map<string, Record<string, unknown>>();
  const evidenceIds: string[] = [];
  const seenEvidence = new Set<string>();
  let run: Record<string, unknown> | undefined;
  let planRevision = 0;

  const ensureRun = (runId: string): Record<string, unknown> => {
    if (run === undefined) run = { id: runId, status: 'created', planRevision: 0 };
    return run;
  };

  const recordEvidence = (evidenceId: string): void => {
    if (seenEvidence.has(evidenceId)) return;
    seenEvidence.add(evidenceId);
    evidenceIds.push(evidenceId);
  };

  const ensureAgent = (agentId: string): Record<string, unknown> => {
    const existing = agents.get(agentId);
    if (existing !== undefined) return existing;
    const created: Record<string, unknown> = { agentId, status: 'created' };
    agents.set(agentId, created);
    return created;
  };

  /**
   * A merged task document is re-validated because a projection must never emit a task that
   * violates the task schema (for example after an out-of-order timestamp). Falling back keeps
   * the last valid document; the journal remains the source of truth.
   */
  const patchTask = (taskId: string, patch: Record<string, unknown>): void => {
    const current = tasks.get(taskId);
    if (current === undefined) return;
    const parsed = taskSchema.safeParse(withPatch(current, patch));
    if (parsed.success) tasks.set(taskId, parsed.data);
  };

  for (const event of events) {
    switch (event.type) {
      case 'run.created': {
        const projected = ensureRun(event.runId);
        projected['status'] = 'created';
        projected['projectRoot'] = event.payload.projectRoot;
        projected['gitCommonDir'] = event.payload.gitCommonDir;
        projected['worktreePath'] = event.payload.worktreePath;
        projected['stateRoot'] = event.payload.stateRoot;
        projected['createdAt'] = event.at;
        projected['updatedAt'] = event.at;
        break;
      }
      case 'run.transitioned': {
        const projected = ensureRun(event.runId);
        projected['status'] = event.payload.to;
        projected['updatedAt'] = event.at;
        break;
      }
      case 'run.blocked': {
        const projected = ensureRun(event.runId);
        projected['status'] = 'blocked';
        projected['updatedAt'] = event.at;
        break;
      }
      case 'run.failed': {
        const projected = ensureRun(event.runId);
        projected['status'] = 'failed';
        projected['updatedAt'] = event.at;
        break;
      }
      case 'run.cancelled': {
        const projected = ensureRun(event.runId);
        projected['status'] = 'cancelled';
        projected['updatedAt'] = event.at;
        break;
      }
      case 'run.completed': {
        const projected = ensureRun(event.runId);
        projected['status'] = 'completed';
        projected['updatedAt'] = event.at;
        planRevision = event.payload.planRevision;
        break;
      }
      case 'plan.updated': {
        planRevision = event.payload.planRevision;
        break;
      }
      case 'task.created': {
        tasks.set(event.payload.task.id, event.payload.task);
        break;
      }
      case 'task.transitioned': {
        const patch: Record<string, unknown> = { status: event.payload.to, updatedAt: event.at };
        if (event.payload.attempt !== undefined) patch['attempts'] = event.payload.attempt;
        patchTask(event.payload.taskId, patch);
        break;
      }
      case 'task.leased': {
        patchTask(event.payload.taskId, {
          status: 'leased',
          updatedAt: event.at,
          lease: {
            owner: event.payload.owner,
            fencingToken: event.payload.fencingToken,
            expiresAt: event.payload.expiresAt,
          },
        });
        break;
      }
      case 'task.reported': {
        const current = tasks.get(event.payload.taskId);
        const merged = [
          ...new Set([...(current?.evidenceIds ?? []), ...event.payload.evidenceIds]),
        ];
        for (const evidenceId of event.payload.evidenceIds) recordEvidence(evidenceId);
        patchTask(event.payload.taskId, {
          status: 'reported',
          updatedAt: event.at,
          evidenceIds: merged,
        });
        break;
      }
      case 'evidence.recorded': {
        recordEvidence(event.payload.evidenceId);
        break;
      }
      case 'worker.started': {
        const agent = ensureAgent(event.payload.agentId);
        agent['taskId'] = event.payload.taskId;
        agent['backend'] = event.payload.backend;
        agent['status'] = 'started';
        agent['startedAt'] = event.at;
        break;
      }
      case 'worker.stopped': {
        const agent = ensureAgent(event.payload.agentId);
        agent['status'] = 'stopped';
        agent['stoppedAt'] = event.at;
        break;
      }
    }
  }

  const projectedRun =
    run === undefined ? null : parseProjection(projectedRunSchema, run, 'run view');
  const projectedAgents = [...agents.values()].map((agent) =>
    parseProjection(projectedAgentSchema, agent, 'agent view'),
  );
  const last = events.at(-1);

  return {
    runId: events[0]?.runId ?? null,
    revision: last?.revision ?? 0,
    lastEventHash: last === undefined ? undefined : eventContentHash(last),
    run: projectedRun,
    tasks: [...tasks.values()],
    evidenceIds: [...evidenceIds],
    agents: projectedAgents,
    agentIds: projectedAgents.map((agent) => agent.agentId),
    planRevision,
  };
};

const parseProjection = <TSchema extends z.ZodType>(
  schema: TSchema,
  value: unknown,
  label: string,
): z.infer<TSchema> => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new JournalError('corrupt-journal', `journal events do not produce a valid ${label}`);
  }
  return parsed.data;
};
