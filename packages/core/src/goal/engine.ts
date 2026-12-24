import { z } from 'zod';

import {
  DomainError,
  assertAcyclicDependencies,
  compareOpaqueIds,
  type Task,
  type TaskStatus,
} from '../domain/index.js';
import {
  PlanningConformanceError,
  authorizePlanExecution,
  parsePlanCard,
  type PlanCard,
  type PlanExecutionAuthorization,
} from '../conformance/index.js';
import { canonicalJson, sha256Hex } from '../state/index.js';

import { GoalError } from './errors.js';
import {
  completeGoalInputSchema,
  createGoalInputSchema,
  goalCheckpointInputSchema,
  goalCompletionSchema,
  goalIdSchema,
  goalLedgerEntrySchema,
  goalRecordSchema,
  goalSteerInputSchema,
  type CompleteGoalInput,
  type CreateGoalInput,
  type GoalBody,
  type GoalCheckpointInput,
  type GoalId,
  type GoalLedgerEntry,
  type GoalLedgerPayload,
  type GoalRecord,
  type GoalSteerDirective,
  type GoalSteerInput,
  type GoalStatusView,
  type GoalTaskInput,
} from './types.js';

const GOAL_ACTOR = 'leader' as const;

const describeIssues = (issues: readonly { path: PropertyKey[]; message: string }[]): string =>
  issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
    .join('; ');

const invalid = (message: string): never => {
  throw new GoalError('invalid-input', message);
};

const requireNow = (now: Date): string => {
  if (Number.isNaN(now.getTime())) return invalid('clock returned an invalid date');
  return now.toISOString();
};

const parseInput = <T>(schema: z.ZodType<T>, raw: unknown): T => {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return invalid(describeIssues(parsed.error.issues));
  return parsed.data;
};

const parsePlan = (raw: unknown): PlanCard => {
  try {
    return parsePlanCard(raw);
  } catch (error) {
    if (error instanceof PlanningConformanceError) {
      throw new GoalError(
        error.code === 'approval-missing' ? 'approval-missing' : 'invalid-input',
        error.message,
      );
    }
    throw new GoalError('invalid-input', 'plan card is invalid');
  }
};

const authorization = (card: PlanCard): PlanExecutionAuthorization => {
  try {
    return authorizePlanExecution(card);
  } catch (error) {
    if (error instanceof PlanningConformanceError) {
      throw new GoalError(
        error.code === 'approval-missing' ? 'approval-missing' : 'invalid-input',
        error.message,
      );
    }
    throw new GoalError('approval-missing', 'the plan has no execution authorization');
  }
};

const goalBodyFromRecord = (record: GoalRecord): GoalBody => ({
  schemaVersion: record.schemaVersion,
  goalId: record.goalId,
  runId: record.runId,
  title: record.title,
  objective: record.objective,
  status: record.status,
  revision: record.revision,
  plan: record.plan,
  scope: record.scope,
  createdBy: record.createdBy,
  evidenceSource: record.evidenceSource,
  tasks: record.tasks,
  annotations: record.annotations,
  ...(record.completion === undefined ? {} : { completion: record.completion }),
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
  ...(record.previousRevisionSha256 === undefined
    ? {}
    : { previousRevisionSha256: record.previousRevisionSha256 }),
});

const goalRecordHash = (body: GoalBody): string => sha256Hex(canonicalJson(body));

export const parseGoalRecord = (raw: unknown): GoalRecord => {
  const parsed = goalRecordSchema.safeParse(raw);
  if (!parsed.success) {
    throw new GoalError(
      'state-invalid',
      `goal record is invalid: ${describeIssues(parsed.error.issues)}`,
    );
  }
  const body = goalBodyFromRecord(parsed.data);
  if (goalRecordHash(body) !== parsed.data.recordSha256) {
    throw new GoalError('state-invalid', 'goal record digest does not match');
  }
  return parsed.data;
};

const ledgerEntryBody = (entry: GoalLedgerEntry): Omit<GoalLedgerEntry, 'entrySha256'> => ({
  schemaVersion: entry.schemaVersion,
  seq: entry.seq,
  goalId: entry.goalId,
  revision: entry.revision,
  at: entry.at,
  actor: entry.actor,
  goalSha256: entry.goalSha256,
  payload: entry.payload,
  ...(entry.previousEntrySha256 === undefined
    ? {}
    : { previousEntrySha256: entry.previousEntrySha256 }),
});

const ledgerEntryHash = (body: Omit<GoalLedgerEntry, 'entrySha256'>): string =>
  sha256Hex(canonicalJson(body));

export const parseLedgerEntry = (raw: unknown): GoalLedgerEntry => {
  const parsed = goalLedgerEntrySchema.safeParse(raw);
  if (!parsed.success) {
    throw new GoalError(
      'state-invalid',
      `goal ledger entry is invalid: ${describeIssues(parsed.error.issues)}`,
    );
  }
  if (ledgerEntryHash(ledgerEntryBody(parsed.data)) !== parsed.data.entrySha256) {
    throw new GoalError('state-invalid', 'goal ledger entry digest does not match');
  }
  return parsed.data;
};

export const makeLedgerEntry = (input: {
  readonly seq: number;
  readonly goalId: string;
  readonly revision: number;
  readonly at: string;
  readonly goalSha256: string;
  readonly payload: GoalLedgerPayload;
  readonly previousEntrySha256?: string;
}): GoalLedgerEntry => {
  const body = {
    schemaVersion: 1 as const,
    seq: input.seq,
    goalId: input.goalId,
    revision: input.revision,
    at: input.at,
    actor: GOAL_ACTOR,
    goalSha256: input.goalSha256,
    payload: input.payload,
    ...(input.previousEntrySha256 === undefined
      ? {}
      : { previousEntrySha256: input.previousEntrySha256 }),
  };
  const parsed = goalLedgerEntrySchema.safeParse({
    ...body,
    entrySha256: sha256Hex(canonicalJson(body)),
  });
  if (!parsed.success) {
    throw new GoalError(
      'state-invalid',
      `goal ledger entry cannot be created: ${describeIssues(parsed.error.issues)}`,
    );
  }
  return parsed.data;
};

const normalizePath = (value: string): string => value.replace(/\\/g, '/');

export const assertGoalScope = (scope: readonly string[], tasks: readonly Task[]): void => {
  const normalized = scope.map(normalizePath);
  for (const task of tasks) {
    for (const writePath of task.writePaths) {
      const candidate = normalizePath(writePath);
      const allowed = normalized.some(
        (scopePath) => candidate === scopePath || candidate.startsWith(`${scopePath}/`),
      );
      if (!allowed) {
        throw new GoalError(
          'invalid-input',
          `task "${task.id}" writes outside the approved plan scope`,
        );
      }
    }
  }
};

const materializeTask = (input: GoalTaskInput, runId: string, at: string): Task => ({
  schemaVersion: 1,
  id: input.id,
  runId,
  title: input.title,
  description: input.objective,
  role: input.role,
  status: 'pending',
  dependencies: [...input.dependencies],
  writePaths: [...input.writePaths],
  acceptanceCriteria: [...input.acceptanceCriteria],
  priority: input.priority,
  attempts: 0,
  maxAttempts: input.maxAttempts,
  createdAt: at,
  updatedAt: at,
  evidenceIds: [],
});

const validateDag = (tasks: readonly Task[]): void => {
  try {
    assertAcyclicDependencies(tasks);
  } catch (error) {
    if (error instanceof DomainError) {
      throw new GoalError('invalid-input', error.message);
    }
    throw new GoalError('invalid-input', 'goal task dependencies are invalid');
  }
};

export interface CreatedGoal {
  readonly goal: GoalRecord;
  readonly ledgerEntry: GoalLedgerEntry;
}

export const createGoalRecord = (raw: unknown, now: Date, newGoalId: () => string): CreatedGoal => {
  const input = parseInput<CreateGoalInput>(createGoalInputSchema, raw);
  const at = requireNow(now);
  const card = parsePlan(input.planCard);
  const plan = authorization(card);
  if (card.plan.runId !== input.runId) {
    throw new GoalError('invalid-input', 'the plan card belongs to another run');
  }
  const scope = [...new Set(card.plan.affectedPaths.map((entry) => entry.path))];
  const rawGoalId = input.goalId ?? newGoalId();
  const goalId = parseInput<GoalId>(goalIdSchema, rawGoalId);
  const tasks = input.tasks.map((task) => materializeTask(task, input.runId, at));
  validateDag(tasks);
  assertGoalScope(scope, tasks);
  const body: GoalBody = {
    schemaVersion: 1,
    goalId,
    runId: input.runId,
    title: input.title,
    objective: input.objective,
    status: 'active',
    revision: 1,
    plan,
    scope,
    createdBy: input.createdBy,
    evidenceSource: input.evidenceSource,
    tasks,
    annotations: [],
    createdAt: at,
    updatedAt: at,
  };
  const goal = parseGoalRecord({ ...body, recordSha256: goalRecordHash(body) });
  const ledgerEntry = makeLedgerEntry({
    seq: 1,
    goalId,
    revision: 1,
    at,
    goalSha256: goal.recordSha256,
    payload: {
      type: 'created',
      planCardSha256: card.cardSha256,
      taskIds: tasks.map((task) => task.id),
    },
  });
  return { goal, ledgerEntry };
};

const assertExpectedRevision = (goal: GoalRecord, expectedRevision: number): void => {
  if (goal.revision !== expectedRevision) {
    throw new GoalError(
      'state-invalid',
      `goal revision is ${String(goal.revision)}, not ${String(expectedRevision)}`,
    );
  }
  if (goal.status !== 'active') {
    throw new GoalError('state-invalid', 'goal is not active');
  }
};

const nextBody = (
  goal: GoalRecord,
  at: string,
  patch: Pick<GoalBody, 'tasks' | 'annotations'> & Partial<Pick<GoalBody, 'status' | 'completion'>>,
): GoalRecord => {
  if (Date.parse(at) < Date.parse(goal.updatedAt)) {
    throw new GoalError(
      'state-invalid',
      'clock moved before the previous goal revision; refusing to poison the ledger',
    );
  }
  const body: GoalBody = {
    ...goalBodyFromRecord(goal),
    ...patch,
    revision: goal.revision + 1,
    previousRevisionSha256: goal.recordSha256,
    updatedAt: at,
  };
  try {
    return parseGoalRecord({ ...body, recordSha256: goalRecordHash(body) });
  } catch (error) {
    if (error instanceof GoalError && error.code === 'state-invalid') {
      throw new GoalError('invalid-input', error.message);
    }
    throw error;
  }
};

export interface AppliedCheckpoint {
  readonly goal: GoalRecord;
  readonly ledgerPayload: GoalLedgerPayload;
  readonly taskId: string;
  readonly status: GoalCheckpointInput['status'];
  readonly evidenceIds: readonly string[];
}

const ALLOWED_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ['running', 'blocked', 'failed'],
  ready: [],
  leased: [],
  running: ['completed', 'blocked', 'failed'],
  reported: [],
  validating: [],
  completed: [],
  blocked: ['running', 'failed'],
  failed: ['running'],
  cancelled: [],
  superseded: [],
};

export const applyCheckpoint = (
  rawGoal: GoalRecord,
  rawInput: unknown,
  now: Date,
): AppliedCheckpoint => {
  const goal = parseGoalRecord(rawGoal);
  const input = parseInput<GoalCheckpointInput>(goalCheckpointInputSchema, rawInput);
  assertExpectedRevision(goal, input.expectedRevision);
  const at = requireNow(now);
  const index = goal.tasks.findIndex((task) => task.id === input.taskId);
  if (index < 0) throw new GoalError('invalid-input', 'checkpoint task does not exist');
  const task = goal.tasks[index];
  if (task === undefined) throw new GoalError('state-invalid', 'checkpoint task is missing');
  if (!ALLOWED_TRANSITIONS[task.status].includes(input.status)) {
    throw new GoalError(
      'invalid-input',
      `task "${task.id}" cannot move from ${task.status} to ${input.status}`,
    );
  }
  if (input.status === 'running' || input.status === 'completed') {
    const incomplete = task.dependencies.filter((dependencyId) => {
      const dependency = goal.tasks.find((candidate) => candidate.id === dependencyId);
      return dependency?.status !== 'completed';
    });
    if (incomplete.length > 0) {
      throw new GoalError('gate-blocked', 'a task cannot start before its dependencies', {
        blockers: incomplete.map((dependencyId) => `dependency ${dependencyId} is incomplete`),
      });
    }
  }
  if (input.status === 'completed' && input.evidenceIds.length === 0) {
    throw new GoalError('invalid-input', 'a completed task requires evidence');
  }
  const attempts = input.status === 'running' ? task.attempts + 1 : task.attempts;
  if (attempts > task.maxAttempts) {
    throw new GoalError('gate-blocked', `task "${task.id}" has exhausted its attempts`, {
      blockers: [`task ${task.id} attempt budget is exhausted`],
    });
  }
  const updatedTask: Task = {
    ...task,
    status: input.status,
    attempts,
    evidenceIds: [...input.evidenceIds],
    updatedAt: at,
  };
  const tasks = goal.tasks.map((candidate, taskIndex) =>
    taskIndex === index ? updatedTask : candidate,
  );
  const next = nextBody(goal, at, { tasks, annotations: goal.annotations });
  return {
    goal: next,
    ledgerPayload: {
      type: 'checkpointed',
      taskId: input.taskId,
      status: input.status,
      evidenceIds: [...input.evidenceIds],
      summary: input.summary,
    },
    taskId: input.taskId,
    status: input.status,
    evidenceIds: [...input.evidenceIds],
  };
};

interface SteerResult {
  readonly goal: GoalRecord;
  readonly changedTaskIds: readonly string[];
}

const findTask = (goal: GoalRecord, taskId: string): Task => {
  const task = goal.tasks.find((candidate) => candidate.id === taskId);
  if (task === undefined) throw new GoalError('invalid-input', `task "${taskId}" does not exist`);
  return task;
};

const assertNewIds = (goal: GoalRecord, inputs: readonly GoalTaskInput[]): void => {
  const ids = new Set(goal.tasks.map((task) => task.id));
  for (const input of inputs) {
    if (ids.has(input.id)) {
      throw new GoalError('invalid-input', `task "${input.id}" already exists`);
    }
    ids.add(input.id);
  }
};

const assertDependenciesAreSchedulable = (
  goal: GoalRecord,
  dependencies: readonly string[],
): void => {
  for (const dependencyId of dependencies) {
    const dependency = goal.tasks.find((task) => task.id === dependencyId);
    if (dependency?.status === 'superseded') {
      throw new GoalError(
        'invalid-input',
        `dependency "${dependencyId}" is superseded and can never complete`,
      );
    }
  }
};

const appendAnnotation = (
  goal: GoalRecord,
  at: string,
  note: string,
  taskId?: string,
): GoalBody['annotations'] => [
  ...goal.annotations,
  { at, note, ...(taskId === undefined ? {} : { taskId }) },
];

const applyAdd = (
  goal: GoalRecord,
  at: string,
  task: GoalTaskInput,
  reason: string,
): SteerResult => {
  assertNewIds(goal, [task]);
  assertDependenciesAreSchedulable(goal, task.dependencies);
  const created = materializeTask(task, goal.runId, at);
  assertGoalScope(goal.scope, [created]);
  const tasks = [...goal.tasks, created];
  validateDag(tasks);
  return {
    goal: nextBody(goal, at, {
      tasks,
      annotations: appendAnnotation(goal, at, reason, task.id),
    }),
    changedTaskIds: [task.id],
  };
};

const applyReorder = (
  goal: GoalRecord,
  at: string,
  order: readonly string[],
  reason: string,
): SteerResult => {
  const pending = goal.tasks.filter((task) => task.status === 'pending');
  if (order.length < 2) throw new GoalError('invalid-input', 'reorder needs at least two tasks');
  if (new Set(order).size !== order.length) {
    throw new GoalError('invalid-input', 'reorder ids must be unique');
  }
  const pendingIds = new Set(pending.map((task) => task.id));
  if (order.length !== pending.length || order.some((id) => !pendingIds.has(id))) {
    throw new GoalError('invalid-input', 'reorder must list every pending task');
  }
  const priority = new Map(order.map((taskId, index) => [taskId, order.length - index]));
  const tasks = goal.tasks.map((task) =>
    task.status === 'pending'
      ? { ...task, priority: priority.get(task.id) ?? task.priority, updatedAt: at }
      : task,
  );
  return {
    goal: nextBody(goal, at, { tasks, annotations: appendAnnotation(goal, at, reason) }),
    changedTaskIds: [...order],
  };
};

const applyRevise = (
  goal: GoalRecord,
  at: string,
  taskId: string,
  title: string | undefined,
  objective: string | undefined,
  reason: string,
): SteerResult => {
  const task = findTask(goal, taskId);
  if (task.status !== 'pending') {
    throw new GoalError('invalid-input', 'only pending task wording can be revised');
  }
  const tasks = goal.tasks.map((candidate) =>
    candidate.id === taskId
      ? {
          ...candidate,
          title: title ?? candidate.title,
          description: objective ?? candidate.description,
          updatedAt: at,
        }
      : candidate,
  );
  return {
    goal: nextBody(goal, at, {
      tasks,
      annotations: appendAnnotation(goal, at, reason, taskId),
    }),
    changedTaskIds: [taskId],
  };
};

const applyAnnotate = (
  goal: GoalRecord,
  at: string,
  note: string,
  taskId: string | undefined,
): SteerResult => {
  if (taskId !== undefined) findTask(goal, taskId);
  return {
    goal: nextBody(goal, at, {
      tasks: goal.tasks,
      annotations: appendAnnotation(goal, at, note, taskId),
    }),
    changedTaskIds: taskId === undefined ? [] : [taskId],
  };
};

const applySupersede = (
  goal: GoalRecord,
  at: string,
  taskId: string,
  replacementTaskId: string | undefined,
  reason: string,
): SteerResult => {
  const source = findTask(goal, taskId);
  if (source.status === 'completed' || source.status === 'superseded') {
    throw new GoalError('invalid-input', 'a completed or superseded task cannot be superseded');
  }
  if (replacementTaskId !== undefined) {
    if (replacementTaskId === taskId) {
      throw new GoalError('invalid-input', 'a task cannot replace itself');
    }
    const replacement = findTask(goal, replacementTaskId);
    if (replacement.status === 'superseded') {
      throw new GoalError('invalid-input', 'a superseded task cannot be a replacement');
    }
  }
  const dependents = goal.tasks.filter((task) => task.dependencies.includes(taskId));
  if (dependents.length > 0 && replacementTaskId === undefined) {
    throw new GoalError(
      'invalid-input',
      'a task with dependents needs a replacement before it can be superseded',
    );
  }
  for (const dependent of dependents) {
    if (dependent.status !== 'pending') {
      throw new GoalError('invalid-input', 'an active dependent prevents superseding this task');
    }
  }
  const tasks = goal.tasks.map((task) => {
    if (task.id === taskId) {
      return { ...task, status: 'superseded' as const, updatedAt: at };
    }
    if (dependentReplacement(task, taskId, replacementTaskId)) {
      return {
        ...task,
        dependencies: task.dependencies.map((dependency) =>
          dependency === taskId ? (replacementTaskId as string) : dependency,
        ),
        updatedAt: at,
      };
    }
    return task;
  });
  validateDag(tasks);
  return {
    goal: nextBody(goal, at, {
      tasks,
      annotations: appendAnnotation(goal, at, `superseded: ${reason}`, taskId),
    }),
    changedTaskIds: [...new Set([taskId, ...dependents.map((task) => task.id)])],
  };
};

const dependentReplacement = (
  task: Task,
  sourceId: string,
  replacementId: string | undefined,
): boolean =>
  replacementId !== undefined && task.dependencies.includes(sourceId) && task.id !== sourceId;

const applySplit = (
  goal: GoalRecord,
  at: string,
  taskId: string,
  parts: readonly GoalTaskInput[],
  reason: string,
): SteerResult => {
  const source = findTask(goal, taskId);
  if (source.status !== 'pending' && source.status !== 'blocked') {
    throw new GoalError('invalid-input', 'only a pending or blocked task can be split');
  }
  assertNewIds(goal, parts);
  assertDependenciesAreSchedulable(goal, source.dependencies);
  for (const part of parts) {
    assertDependenciesAreSchedulable(goal, part.dependencies);
  }
  if (parts.some((part) => part.dependencies.includes(taskId))) {
    throw new GoalError('invalid-input', 'a split part cannot depend on the source task');
  }
  const coveredPaths = new Set(parts.flatMap((part) => part.writePaths));
  for (const sourcePath of source.writePaths) {
    if (!coveredPaths.has(sourcePath)) {
      throw new GoalError('invalid-input', 'split parts must cover every source write path');
    }
  }
  const coveredCriteria = new Set(parts.flatMap((part) => part.acceptanceCriteria));
  for (const criterion of source.acceptanceCriteria) {
    if (!coveredCriteria.has(criterion)) {
      throw new GoalError('invalid-input', 'split parts must preserve every source criterion');
    }
  }
  const dependents = goal.tasks.filter((task) => task.dependencies.includes(taskId));
  for (const dependent of dependents) {
    if (dependent.status !== 'pending') {
      throw new GoalError('invalid-input', 'an active dependent prevents splitting this task');
    }
  }
  const partIds = parts.map((part) => part.id);
  const created = parts.map((part) =>
    materializeTask(
      {
        ...part,
        dependencies: [...new Set([...source.dependencies, ...part.dependencies])],
      },
      goal.runId,
      at,
    ),
  );
  assertGoalScope(goal.scope, created);
  const tasks = goal.tasks.map((task) => {
    if (task.id === taskId) return { ...task, status: 'superseded' as const, updatedAt: at };
    if (dependents.some((dependent) => dependent.id === task.id)) {
      return {
        ...task,
        dependencies: task.dependencies.flatMap((dependency) =>
          dependency === taskId ? partIds : [dependency],
        ),
        updatedAt: at,
      };
    }
    return task;
  });
  const nextTasks = [...tasks, ...created];
  validateDag(nextTasks);
  return {
    goal: nextBody(goal, at, {
      tasks: nextTasks,
      annotations: appendAnnotation(goal, at, `split: ${reason}`, taskId),
    }),
    changedTaskIds: [...new Set([taskId, ...partIds, ...dependents.map((task) => task.id)])],
  };
};

export const applySteering = (
  rawGoal: GoalRecord,
  rawInput: unknown,
  now: Date,
): {
  readonly goal: GoalRecord;
  readonly ledgerPayload: GoalLedgerPayload;
  readonly changedTaskIds: readonly string[];
} => {
  const goal = parseGoalRecord(rawGoal);
  const input = parseInput<GoalSteerInput>(goalSteerInputSchema, rawInput);
  assertExpectedRevision(goal, input.expectedRevision);
  const at = requireNow(now);
  const directive: GoalSteerDirective = input.directive;
  let result: SteerResult;
  switch (directive.kind) {
    case 'add':
      result = applyAdd(goal, at, directive.task, directive.reason);
      break;
    case 'reorder':
      result = applyReorder(goal, at, directive.order, directive.reason);
      break;
    case 'revise':
      result = applyRevise(
        goal,
        at,
        directive.taskId,
        directive.title,
        directive.objective,
        directive.reason,
      );
      break;
    case 'annotate':
      result = applyAnnotate(goal, at, directive.note, directive.taskId);
      break;
    case 'supersede':
      result = applySupersede(
        goal,
        at,
        directive.taskId,
        directive.replacementTaskId,
        directive.reason,
      );
      break;
    case 'split':
      result = applySplit(goal, at, directive.taskId, directive.parts, directive.reason);
      break;
    default: {
      const exhaustive: never = directive;
      return exhaustive;
    }
  }
  return {
    ...result,
    ledgerPayload: {
      type: 'steered',
      kind: directive.kind,
      changedTaskIds: [...result.changedTaskIds],
      reason: directive.reason,
    },
  };
};

export const assertPlanBinding = (goal: GoalRecord, rawCard: unknown): PlanCard => {
  const card = parsePlan(rawCard);
  const plan = authorization(card);
  if (
    card.plan.runId !== goal.runId ||
    plan.planId !== goal.plan.planId ||
    plan.planRevision !== goal.plan.planRevision ||
    plan.planSha256 !== goal.plan.planSha256 ||
    plan.cardSha256 !== goal.plan.cardSha256 ||
    plan.baseBranch !== goal.plan.baseBranch ||
    plan.executionBranch !== goal.plan.executionBranch
  ) {
    throw new GoalError('state-invalid', 'the completion plan does not match the goal plan');
  }
  const scope = [...new Set(card.plan.affectedPaths.map((entry) => entry.path))];
  if (scope.length !== goal.scope.length || scope.some((entry) => !goal.scope.includes(entry))) {
    throw new GoalError('state-invalid', 'the completion plan scope does not match the goal');
  }
  return card;
};

export interface CompletionInput {
  readonly reviewer: { readonly identity: string; readonly sessionId?: string | undefined };
  readonly architect: { readonly identity: string; readonly sessionId?: string | undefined };
  readonly codeReviewEvidenceSha256: string;
}

export const buildCompletionRecord = (
  rawGoal: GoalRecord,
  rawInput: unknown,
  completion: CompletionInput,
  now: Date,
): GoalRecord => {
  const goal = parseGoalRecord(rawGoal);
  const input = parseInput<CompleteGoalInput>(completeGoalInputSchema, rawInput);
  assertExpectedRevision(goal, input.expectedRevision);
  const at = requireNow(now);
  const taskEvidence = goal.tasks
    .filter((task) => task.status === 'completed')
    .map((task) => ({ taskId: task.id, evidenceIds: [...task.evidenceIds] }));
  if (taskEvidence.length === 0) {
    throw new GoalError('gate-blocked', 'goal completion requires completed tasks', {
      blockers: ['no completed task evidence'],
    });
  }
  const record = goalCompletionSchema.safeParse({
    completedAt: at,
    planCardSha256: goal.plan.cardSha256,
    planSha256: goal.plan.planSha256,
    evidenceSource: goal.evidenceSource,
    cleanupEvidenceId: input.cleanupEvidenceId,
    postCleanupVerificationEvidenceId: input.postCleanupVerificationEvidenceId,
    finalVerificationEvidenceId: input.finalVerificationEvidenceId,
    codeReviewEvidenceId: input.codeReviewEvidenceId,
    codeReviewEvidenceSha256: completion.codeReviewEvidenceSha256,
    reviewer: completion.reviewer,
    architect: completion.architect,
    architectureInvariants: input.architectureInvariants,
    taskEvidence,
  });
  if (!record.success) {
    throw new GoalError('gate-blocked', 'goal completion evidence is incomplete', {
      blockers: ['completion record is invalid'],
    });
  }
  return nextBody(goal, at, {
    status: 'completed',
    completion: record.data,
    tasks: goal.tasks,
    annotations: goal.annotations,
  });
};

export const readyTaskIds = (goal: GoalRecord): readonly string[] =>
  goal.tasks
    .filter(
      (task) =>
        task.status === 'pending' &&
        task.dependencies.every(
          (dependencyId) =>
            goal.tasks.find((candidate) => candidate.id === dependencyId)?.status === 'completed',
        ),
    )
    .sort((left, right) => right.priority - left.priority || compareOpaqueIds(left.id, right.id))
    .map((task) => task.id);

export const goalStatusView = (goal: GoalRecord): GoalStatusView => {
  const tasks = goal.tasks;
  return {
    goalId: goal.goalId,
    status: goal.status,
    revision: goal.revision,
    totalTasks: tasks.length,
    completedTasks: tasks.filter((task) => task.status === 'completed').length,
    supersededTasks: tasks.filter((task) => task.status === 'superseded').length,
    pendingTasks: tasks.filter((task) => task.status === 'pending').length,
    blockedTasks: tasks.filter((task) => task.status === 'blocked').length,
    failedTasks: tasks.filter((task) => task.status === 'failed').length,
    readyTaskIds: readyTaskIds(goal),
  };
};
