import { z } from 'zod';

import { DependencyCycleError, DomainError, MissingDependencyError } from './errors.js';
import {
  SCHEMA_VERSION,
  agentIdSchema,
  agentRoleSchema,
  evidenceIdSchema,
  maxAttemptsSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  repoRelativePathSchema,
  runIdSchema,
  taskIdSchema,
  utcTimestampSchema,
} from './primitives.js';

export const TASK_STATUSES = [
  'pending',
  'ready',
  'leased',
  'running',
  'reported',
  'validating',
  'completed',
  'blocked',
  'failed',
  'cancelled',
  'superseded',
] as const;
export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/** A task is active while it holds a lease or its result is awaiting leader validation. */
export const ACTIVE_TASK_STATUSES = ['leased', 'running', 'reported', 'validating'] as const;
/** Finished tasks must never be rewritten by a run-level stop. */
export const FINISHED_TASK_STATUSES = ['completed', 'superseded', 'cancelled'] as const;

export const taskLeaseSchema = z.strictObject({
  owner: agentIdSchema,
  fencingToken: positiveIntSchema,
  expiresAt: utcTimestampSchema,
});
export type TaskLease = z.infer<typeof taskLeaseSchema>;

const taskBaseSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: taskIdSchema,
  runId: runIdSchema,
  title: z.string().min(1).max(200),
  description: z.string().max(8000),
  role: agentRoleSchema,
  status: taskStatusSchema,
  dependencies: z.array(taskIdSchema).max(64),
  writePaths: z.array(repoRelativePathSchema).max(128),
  acceptanceCriteria: z.array(z.string().min(1).max(2000)).max(64),
  priority: z.int(),
  attempts: nonNegativeIntSchema,
  maxAttempts: maxAttemptsSchema,
  lease: taskLeaseSchema.optional(),
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
  evidenceIds: z.array(evidenceIdSchema).max(256),
});

export const taskSchema = taskBaseSchema
  .refine((task) => !task.dependencies.includes(task.id), {
    error: 'a task must not depend on itself',
    path: ['dependencies'],
  })
  .refine((task) => new Set(task.dependencies).size === task.dependencies.length, {
    error: 'dependencies must be unique',
    path: ['dependencies'],
  })
  .refine((task) => new Set(task.writePaths).size === task.writePaths.length, {
    error: 'writePaths must be unique',
    path: ['writePaths'],
  })
  .refine((task) => task.attempts <= task.maxAttempts, {
    error: 'attempts must not exceed maxAttempts',
    path: ['attempts'],
  })
  .refine((task) => Date.parse(task.updatedAt) >= Date.parse(task.createdAt), {
    error: 'updatedAt must not precede createdAt',
    path: ['updatedAt'],
  });
export type Task = z.infer<typeof taskSchema>;

export interface TaskDependencyGraphNode {
  readonly id: string;
  readonly dependencies: readonly string[];
}

/**
 * Validates a complete task set: duplicate ids, dependencies on unknown tasks, and dependency
 * cycles are rejected. The whole set is required so that a missing node cannot mask a cycle.
 */
export const assertAcyclicDependencies = (tasks: readonly TaskDependencyGraphNode[]): void => {
  const graph = new Map<string, readonly string[]>();
  for (const task of tasks) {
    if (graph.has(task.id)) {
      throw new DomainError('invalid-input', `duplicate task id "${task.id}"`);
    }
    if (task.dependencies.includes(task.id)) {
      throw new DependencyCycleError([task.id]);
    }
    graph.set(task.id, task.dependencies);
  }

  for (const task of tasks) {
    for (const dependencyId of task.dependencies) {
      if (!graph.has(dependencyId)) {
        throw new MissingDependencyError(task.id, dependencyId);
      }
    }
  }

  const state = new Map<string, 'visiting' | 'done'>();
  const path: string[] = [];

  const visit = (id: string): void => {
    const current = state.get(id);
    if (current === 'done') return;
    if (current === 'visiting') {
      throw new DependencyCycleError([...path.slice(path.indexOf(id)), id]);
    }
    state.set(id, 'visiting');
    path.push(id);
    for (const dependencyId of graph.get(id) ?? []) {
      visit(dependencyId);
    }
    path.pop();
    state.set(id, 'done');
  };

  for (const task of tasks) {
    visit(task.id);
  }
};
