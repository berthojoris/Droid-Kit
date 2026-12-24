import { z } from 'zod';

import {
  SCHEMA_VERSION,
  agentRoleSchema,
  assertAcyclicDependencies,
  eventActorSchema,
  evidenceIdSchema,
  maxAttemptsSchema,
  opaqueIdSchema,
  positiveIntSchema,
  repoRelativePathSchema,
  reviewerSchema,
  runIdSchema,
  sha256Schema,
  taskIdSchema,
  taskSchema,
  utcTimestampSchema,
} from '../domain/index.js';
import { evidenceSourceSchema } from '../evidence/index.js';
import { planCardSchema, planExecutionAuthorizationSchema } from '../conformance/index.js';

const text = (maximum: number): z.ZodString => z.string().min(1).max(maximum);

export const goalIdSchema = opaqueIdSchema.refine(
  (value) => value.startsWith('g-'),
  'expected a goal id beginning with "g-"',
);
export type GoalId = z.infer<typeof goalIdSchema>;

export const GOAL_STATUSES = ['active', 'completed'] as const;
export const goalStatusSchema = z.enum(GOAL_STATUSES);
export type GoalStatus = z.infer<typeof goalStatusSchema>;

export const GOAL_CHECKPOINT_STATUSES = ['running', 'completed', 'blocked', 'failed'] as const;
export const goalCheckpointStatusSchema = z.enum(GOAL_CHECKPOINT_STATUSES);
export type GoalCheckpointStatus = z.infer<typeof goalCheckpointStatusSchema>;

export const goalAnnotationSchema = z.strictObject({
  at: utcTimestampSchema,
  note: text(2000),
  taskId: taskIdSchema.optional(),
});
export type GoalAnnotation = z.infer<typeof goalAnnotationSchema>;

export const goalInvariantSchema = z.strictObject({
  invariant: text(1000),
  source: text(1000),
  implementationEvidenceId: evidenceIdSchema,
  testEvidenceId: evidenceIdSchema,
  reviewEvidenceId: evidenceIdSchema,
});
export type GoalInvariant = z.infer<typeof goalInvariantSchema>;

export const goalCompletionSchema = z.strictObject({
  completedAt: utcTimestampSchema,
  planCardSha256: sha256Schema,
  planSha256: sha256Schema,
  evidenceSource: evidenceSourceSchema,
  cleanupEvidenceId: evidenceIdSchema,
  postCleanupVerificationEvidenceId: evidenceIdSchema,
  finalVerificationEvidenceId: evidenceIdSchema,
  codeReviewEvidenceId: evidenceIdSchema,
  codeReviewEvidenceSha256: sha256Schema,
  reviewer: reviewerSchema,
  architect: reviewerSchema,
  architectureInvariants: z.array(goalInvariantSchema).min(1).max(64),
  taskEvidence: z
    .array(
      z.strictObject({
        taskId: taskIdSchema,
        evidenceIds: z.array(evidenceIdSchema).min(1).max(64),
      }),
    )
    .min(1)
    .max(64),
});
export type GoalCompletion = z.infer<typeof goalCompletionSchema>;

const goalTaskInputBaseSchema = z.strictObject({
  id: taskIdSchema,
  title: text(200),
  objective: text(8000),
  role: agentRoleSchema.default('executor'),
  dependencies: z.array(taskIdSchema).max(64).default([]),
  writePaths: z.array(repoRelativePathSchema).max(128).default([]),
  acceptanceCriteria: z.array(text(2000)).min(1).max(64),
  priority: z.int().default(0),
  maxAttempts: maxAttemptsSchema.default(3),
});
export const goalTaskInputSchema = goalTaskInputBaseSchema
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
  });
export type GoalTaskInput = z.infer<typeof goalTaskInputSchema>;

const goalBodySchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  goalId: goalIdSchema,
  runId: runIdSchema,
  title: text(200),
  objective: text(4000),
  status: goalStatusSchema,
  revision: positiveIntSchema,
  plan: planExecutionAuthorizationSchema,
  scope: z.array(repoRelativePathSchema).max(128),
  createdBy: reviewerSchema,
  evidenceSource: evidenceSourceSchema,
  tasks: z.array(taskSchema).min(1).max(64),
  annotations: z.array(goalAnnotationSchema).max(256),
  completion: goalCompletionSchema.optional(),
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
  previousRevisionSha256: sha256Schema.optional(),
});
export type GoalBody = z.infer<typeof goalBodySchema>;

export const goalRecordSchema = goalBodySchema
  .extend({ recordSha256: sha256Schema })
  .superRefine((goal, context) => {
    if (Date.parse(goal.updatedAt) < Date.parse(goal.createdAt)) {
      context.addIssue({
        code: 'custom',
        path: ['updatedAt'],
        message: 'updatedAt must not precede createdAt',
      });
    }
    const ids = new Set<string>();
    for (const task of goal.tasks) {
      if (ids.has(task.id)) {
        context.addIssue({
          code: 'custom',
          path: ['tasks'],
          message: 'task ids must be unique',
        });
      }
      ids.add(task.id);
      if (task.runId !== goal.runId) {
        context.addIssue({
          code: 'custom',
          path: ['tasks'],
          message: 'every task must belong to the goal run',
        });
      }
    }
    try {
      assertAcyclicDependencies(goal.tasks);
    } catch {
      context.addIssue({
        code: 'custom',
        path: ['tasks'],
        message: 'task dependencies must be acyclic and resolve',
      });
    }
    const expectedPrevious = goal.revision === 1;
    if (expectedPrevious && goal.previousRevisionSha256 !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['previousRevisionSha256'],
        message: 'the first revision has no predecessor',
      });
    }
    if (!expectedPrevious && goal.previousRevisionSha256 === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['previousRevisionSha256'],
        message: 'a later revision must name its predecessor',
      });
    }
    if (goal.status === 'completed' && goal.completion === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['completion'],
        message: 'a completed goal requires a completion record',
      });
    }
    if (goal.status === 'active' && goal.completion !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['completion'],
        message: 'an active goal cannot claim completion',
      });
    }
    if (goal.completion !== undefined) {
      if (goal.completion.completedAt !== goal.updatedAt) {
        context.addIssue({
          code: 'custom',
          path: ['completion', 'completedAt'],
          message: 'completion time must match the record time',
        });
      }
      if (
        goal.completion.evidenceSource.revision !== goal.evidenceSource.revision ||
        goal.completion.evidenceSource.lastEventHash !== goal.evidenceSource.lastEventHash
      ) {
        context.addIssue({
          code: 'custom',
          path: ['completion', 'evidenceSource'],
          message: 'completion must use the goal evidence source',
        });
      }
      if (goal.completion.planCardSha256 !== goal.plan.cardSha256) {
        context.addIssue({
          code: 'custom',
          path: ['completion', 'planCardSha256'],
          message: 'completion must use the goal plan card',
        });
      }
      if (goal.completion.planSha256 !== goal.plan.planSha256) {
        context.addIssue({
          code: 'custom',
          path: ['completion', 'planSha256'],
          message: 'completion must use the goal plan digest',
        });
      }
      if (
        goal.completion.reviewer.identity === goal.completion.architect.identity ||
        goal.completion.reviewer.identity === goal.createdBy.identity ||
        goal.completion.architect.identity === goal.createdBy.identity
      ) {
        context.addIssue({
          code: 'custom',
          path: ['completion', 'reviewer'],
          message: 'completion reviews must be independent',
        });
      }
      const taskIds = new Set(goal.completion.taskEvidence.map((entry) => entry.taskId));
      if (taskIds.size !== goal.completion.taskEvidence.length) {
        context.addIssue({
          code: 'custom',
          path: ['completion', 'taskEvidence'],
          message: 'completion task evidence must be unique',
        });
      }
      const completed = goal.tasks.filter((task) => task.status === 'completed');
      const completedIds = new Set(completed.map((task) => task.id));
      if (
        completedIds.size !== taskIds.size ||
        [...taskIds].some((taskId) => !completedIds.has(taskId))
      ) {
        context.addIssue({
          code: 'custom',
          path: ['completion', 'taskEvidence'],
          message: 'completion must cover every completed task exactly once',
        });
      }
      for (const entry of goal.completion.taskEvidence) {
        const task = completed.find((candidate) => candidate.id === entry.taskId);
        if (
          task !== undefined &&
          (task.evidenceIds.length !== entry.evidenceIds.length ||
            task.evidenceIds.some((evidenceId) => !entry.evidenceIds.includes(evidenceId)))
        ) {
          context.addIssue({
            code: 'custom',
            path: ['completion', 'taskEvidence'],
            message: 'completion evidence must match the task evidence',
          });
        }
      }
    }
  });
export type GoalRecord = z.infer<typeof goalRecordSchema>;

export const createGoalInputSchema = z.strictObject({
  goalId: goalIdSchema.optional(),
  runId: runIdSchema,
  title: text(200),
  objective: text(4000),
  planCard: planCardSchema,
  createdBy: reviewerSchema,
  evidenceSource: evidenceSourceSchema,
  tasks: z.array(goalTaskInputSchema).min(1).max(64),
});
export type CreateGoalInput = z.infer<typeof createGoalInputSchema>;

export const goalCheckpointInputSchema = z.strictObject({
  goalId: goalIdSchema,
  expectedRevision: positiveIntSchema,
  taskId: taskIdSchema,
  status: goalCheckpointStatusSchema,
  evidenceIds: z
    .array(evidenceIdSchema)
    .max(64)
    .default([])
    .refine((ids) => new Set(ids).size === ids.length, 'evidence ids must be unique'),
  summary: text(2000),
});
export type GoalCheckpointInput = z.infer<typeof goalCheckpointInputSchema>;

const steerReason = text(1000);

export const goalSteerDirectiveSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('add'),
    task: goalTaskInputSchema,
    reason: steerReason,
  }),
  z.strictObject({
    kind: z.literal('reorder'),
    order: z.array(taskIdSchema).max(64),
    reason: steerReason,
  }),
  z
    .strictObject({
      kind: z.literal('revise'),
      taskId: taskIdSchema,
      title: text(200).optional(),
      objective: text(8000).optional(),
      reason: steerReason,
    })
    .refine((directive) => directive.title !== undefined || directive.objective !== undefined, {
      error: 'revise must change a title or objective',
      path: ['title'],
    }),
  z.strictObject({
    kind: z.literal('annotate'),
    note: text(2000),
    taskId: taskIdSchema.optional(),
    reason: steerReason,
  }),
  z.strictObject({
    kind: z.literal('supersede'),
    taskId: taskIdSchema,
    replacementTaskId: taskIdSchema.optional(),
    reason: steerReason,
  }),
  z.strictObject({
    kind: z.literal('split'),
    taskId: taskIdSchema,
    parts: z.array(goalTaskInputSchema).min(2).max(32),
    reason: steerReason,
  }),
]);
export type GoalSteerDirective = z.infer<typeof goalSteerDirectiveSchema>;

export const goalSteerInputSchema = z.strictObject({
  goalId: goalIdSchema,
  expectedRevision: positiveIntSchema,
  directive: goalSteerDirectiveSchema,
});
export type GoalSteerInput = z.infer<typeof goalSteerInputSchema>;

export const completeGoalInputSchema = z.strictObject({
  goalId: goalIdSchema,
  expectedRevision: positiveIntSchema,
  planCard: planCardSchema,
  cleanupEvidenceId: evidenceIdSchema,
  postCleanupVerificationEvidenceId: evidenceIdSchema,
  finalVerificationEvidenceId: evidenceIdSchema,
  codeReviewEvidenceId: evidenceIdSchema,
  architectureInvariants: z.array(goalInvariantSchema).min(1).max(64),
});
export type CompleteGoalInput = z.infer<typeof completeGoalInputSchema>;

export const goalLedgerPayloadSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('created'),
    planCardSha256: sha256Schema,
    taskIds: z.array(taskIdSchema).min(1).max(64),
  }),
  z.strictObject({
    type: z.literal('steered'),
    kind: z.enum(['add', 'reorder', 'revise', 'annotate', 'supersede', 'split']),
    changedTaskIds: z.array(taskIdSchema).max(64),
    reason: steerReason,
  }),
  z.strictObject({
    type: z.literal('checkpointed'),
    taskId: taskIdSchema,
    status: goalCheckpointStatusSchema,
    evidenceIds: z.array(evidenceIdSchema).max(64),
    summary: text(2000),
  }),
  z.strictObject({
    type: z.literal('completed'),
    planCardSha256: sha256Schema,
    cleanupEvidenceId: evidenceIdSchema,
    postCleanupVerificationEvidenceId: evidenceIdSchema,
    finalVerificationEvidenceId: evidenceIdSchema,
    codeReviewEvidenceId: evidenceIdSchema,
    reviewerIdentity: text(256),
    architectIdentity: text(256),
    invariantCount: positiveIntSchema,
  }),
]);
export type GoalLedgerPayload = z.infer<typeof goalLedgerPayloadSchema>;

const goalLedgerBaseShape = {
  schemaVersion: z.literal(SCHEMA_VERSION),
  seq: positiveIntSchema,
  goalId: goalIdSchema,
  revision: positiveIntSchema,
  at: utcTimestampSchema,
  actor: eventActorSchema,
  goalSha256: sha256Schema,
  payload: goalLedgerPayloadSchema,
  previousEntrySha256: sha256Schema.optional(),
};

export const goalLedgerEntrySchema = z
  .strictObject({
    ...goalLedgerBaseShape,
    entrySha256: sha256Schema,
  })
  .superRefine((entry, context) => {
    if (entry.seq === 1 && entry.previousEntrySha256 !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['previousEntrySha256'],
        message: 'the first ledger entry has no predecessor',
      });
    }
    if (entry.seq > 1 && entry.previousEntrySha256 === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['previousEntrySha256'],
        message: 'a later ledger entry must name its predecessor',
      });
    }
    if (entry.seq === 1 && entry.payload.type !== 'created') {
      context.addIssue({
        code: 'custom',
        path: ['payload', 'type'],
        message: 'the first ledger entry must create the goal',
      });
    }
    if (entry.seq > 1 && entry.payload.type === 'created') {
      context.addIssue({
        code: 'custom',
        path: ['payload', 'type'],
        message: 'only the first ledger entry may create the goal',
      });
    }
    if (entry.payload.type === 'created' && entry.revision !== 1) {
      context.addIssue({
        code: 'custom',
        path: ['revision'],
        message: 'creation is revision one',
      });
    }
    if (entry.payload.type === 'completed' && entry.seq < 2) {
      context.addIssue({
        code: 'custom',
        path: ['payload', 'type'],
        message: 'completion requires a prior checkpoint',
      });
    }
  });
export type GoalLedgerEntry = z.infer<typeof goalLedgerEntrySchema>;

export interface GoalStatusView {
  readonly goalId: GoalId;
  readonly status: GoalStatus;
  readonly revision: number;
  readonly totalTasks: number;
  readonly completedTasks: number;
  readonly supersededTasks: number;
  readonly pendingTasks: number;
  readonly blockedTasks: number;
  readonly failedTasks: number;
  readonly readyTaskIds: readonly string[];
}
