import path from 'node:path';

import { SCHEMA_VERSION, evidenceSchema, type Task } from '../domain/index.js';
import type { EvidenceSource, ValidationRecord } from '../evidence/registry.js';
import {
  isPortError,
  type ClockPort,
  type GitCommit,
  type GitStatus,
  type IntegrationWorkspace,
  type IntegrationWorkspaceSpec,
  type RunContext,
} from '../ports/index.js';
import { isSchedulerError } from '../scheduler/errors.js';
import { systemClock } from '../state/index.js';
import { isWorktreeError } from '../worktrees/errors.js';
import { omdBranchSchema, type WorktreeRecord, type WorktreeScope } from '../worktrees/types.js';

import { IntegrationError } from './errors.js';
import {
  integrationRequestSchema,
  type IntegrationLeaderOptions,
  type IntegrationRequest,
  type IntegrationResult,
} from './types.js';

const describe = (cause: unknown): string => {
  const message = cause instanceof Error ? cause.message : String(cause);
  let cleaned = '';
  for (const character of message) {
    const code = character.charCodeAt(0);
    cleaned += code < 32 || code === 127 ? ' ' : character;
  }
  return cleaned.trim().slice(0, 512);
};

const errorCode = (cause: unknown): string | undefined => {
  if (!(cause instanceof Error) || !('code' in cause)) return undefined;
  return typeof cause.code === 'string' ? cause.code : undefined;
};

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

const worktreeFailure = (cause: unknown): IntegrationError => {
  if (cause instanceof IntegrationError) return cause;
  const code = isWorktreeError(cause) ? cause.code : errorCode(cause);
  if (code === 'base-mismatch') {
    return new IntegrationError('base-mismatch', 'the worktree base changed', { cause });
  }
  if (code === 'scope-violation' || code === 'stale-result') {
    return new IntegrationError('scope-violation', 'the result is outside the declared scope', {
      cause,
    });
  }
  return new IntegrationError('worktree-invalid', 'the worker worktree cannot be verified', {
    cause,
  });
};

const portFailure = (cause: unknown, label: string): IntegrationError => {
  if (cause instanceof IntegrationError) return cause;
  const code = isPortError(cause) ? cause.code : errorCode(cause);
  if (code === 'aborted')
    return new IntegrationError('aborted', `${label} was cancelled`, { cause });
  if (code === 'git-conflict') {
    return new IntegrationError(
      'integration-conflict',
      `${label} conflicts with the integration head`,
      {
        cause,
      },
    );
  }
  if (code === 'invalid-input') {
    return new IntegrationError('invalid-input', `${label} received an invalid request`, {
      cause,
    });
  }
  return new IntegrationError('integration-io', `${label} failed`, { cause });
};

const evidenceFailure = (cause: unknown, evidenceId: string): IntegrationError => {
  const code = errorCode(cause);
  if (code === 'record-missing') {
    return new IntegrationError('evidence-missing', `evidence record is missing: ${evidenceId}`, {
      cause,
    });
  }
  if (code === 'stale-source') {
    return new IntegrationError('evidence-stale', `evidence is not bound to the current source`, {
      cause,
    });
  }
  return new IntegrationError(
    'evidence-unsatisfied',
    `evidence cannot be verified: ${evidenceId}`,
    {
      cause,
    },
  );
};

export class IntegrationLeader {
  private readonly options: IntegrationLeaderOptions;
  private readonly clock: ClockPort;
  private queue: Promise<unknown> = Promise.resolve();
  private workspace: IntegrationWorkspace | undefined;
  private closed = false;
  private broken: string | undefined;

  constructor(options: IntegrationLeaderOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
  }

  /** Integrates one reported task at a time; calls are serialized even across different tasks. */
  integrate(raw: unknown, signal?: AbortSignal): Promise<IntegrationResult> {
    if (this.closed) {
      return Promise.reject(new IntegrationError('closed', 'the integration leader is closed'));
    }
    const effective = signal ?? new AbortController().signal;
    const next = this.queue.then(
      () => this.integrateOne(raw, effective),
      () => this.integrateOne(raw, effective),
    );
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** Removes the leader-owned checkout; an in-flight integration finishes before cleanup. */
  async close(force = false): Promise<void> {
    this.closed = true;
    await this.queue;
    const workspace = this.workspace;
    if (workspace === undefined) return;
    try {
      await this.options.workspaces.close(workspace, force);
      this.workspace = undefined;
    } catch (cause) {
      throw new IntegrationError('integration-io', 'integration workspace cleanup failed', {
        cause,
      });
    }
  }

  private async integrateOne(raw: unknown, signal: AbortSignal): Promise<IntegrationResult> {
    if (this.broken !== undefined) {
      throw new IntegrationError('integration-broken', this.broken);
    }
    if (isAborted(signal)) throw new IntegrationError('aborted', 'integration was cancelled');
    const parsed = integrationRequestSchema.safeParse(raw);
    if (!parsed.success) {
      throw new IntegrationError('invalid-input', 'integration request is invalid');
    }
    const request = parsed.data;
    const scheduler = this.options.scheduler;
    scheduler.reconcile();
    const task = scheduler.tasksInOrder().find((candidate) => candidate.id === request.taskId);
    if (task === undefined) {
      throw new IntegrationError('task-missing', 'the scheduled task does not exist');
    }
    if (task.status !== 'reported') {
      throw new IntegrationError('task-not-reported', 'only a reported task can be integrated');
    }
    this.assertLease(task, request);

    const worktree = await this.loadWorktree(request);
    const scope = await this.verifyScope(request, worktree);
    const evidenceIds = await this.verifyEvidence(request, worktree);
    if (this.options.evidence.recordEvidence !== undefined && evidenceIds.length >= 256) {
      throw new IntegrationError(
        'evidence-unsatisfied',
        'there is no room for the aggregate evidence id',
      );
    }
    if (isAborted(signal)) throw new IntegrationError('aborted', 'integration was cancelled');

    const workspace = await this.ensureWorkspace(request, worktree, signal);
    if (workspace.base !== worktree.base) {
      throw new IntegrationError('base-mismatch', 'the integration base changed');
    }
    if (scope.base !== worktree.base) {
      throw new IntegrationError('base-mismatch', 'the scope base changed');
    }
    if (isAborted(signal)) throw new IntegrationError('aborted', 'integration was cancelled');
    const previousHead = workspace.head;
    let workspaceStatus: GitStatus;
    try {
      workspaceStatus = await this.options.git.status(workspace.path);
    } catch (cause) {
      this.broken = 'integration checkout status could not be read';
      throw portFailure(cause, 'integration status');
    }
    if (!workspaceStatus.clean || workspaceStatus.head !== previousHead) {
      this.broken = 'integration checkout is not clean';
      throw new IntegrationError('integration-io', this.broken);
    }

    let picked: GitCommit;
    try {
      picked = await this.options.git.cherryPick({
        worktree: workspace.path,
        commit: request.resultCommit,
        expectedHead: previousHead,
      });
    } catch (cause) {
      const failure = portFailure(cause, 'cherry-pick');
      if (failure.code === 'integration-io') this.broken = failure.message;
      throw failure;
    }
    if (picked.parent !== previousHead || picked.commit === previousHead) {
      this.broken = 'Git applied the commit to an unexpected head';
      throw new IntegrationError('integration-io', this.broken);
    }
    if (isAborted(signal)) {
      await this.restore(workspace, previousHead, picked.commit, undefined);
      throw new IntegrationError('aborted', 'integration was cancelled after cherry-pick');
    }

    const context: RunContext = {
      schemaVersion: SCHEMA_VERSION,
      runId: scheduler.runId,
      projectRoot: worktree.repositoryRoot,
      worktreePath: workspace.path,
      planRevision: request.planRevision,
      repoBase: worktree.base,
      taskId: request.taskId,
      resultCommit: picked.commit,
    };

    // The aggregate gate can outlive the lease. Renew at a third of the TTL while it runs and
    // abort the validator as soon as renewal fails, so completion cannot use an expired token.
    let fencingToken = request.fencingToken;
    let heartbeatFailure: unknown;
    let heartbeatBusy = false;
    let heartbeatStopped = false;
    const validatorController = new AbortController();
    const forwardAbort = (): void => {
      validatorController.abort();
    };
    signal.addEventListener('abort', forwardAbort, { once: true });
    const heartbeatTimer = setInterval(
      () => {
        if (heartbeatBusy || heartbeatStopped) return;
        heartbeatBusy = true;
        try {
          const renewed = scheduler.heartbeat(request.taskId, request.owner, fencingToken);
          const nextToken = renewed.lease?.fencingToken;
          if (nextToken === undefined) throw new Error('heartbeat returned no lease');
          fencingToken = nextToken;
        } catch (cause) {
          heartbeatFailure = cause;
          validatorController.abort();
        } finally {
          heartbeatBusy = false;
        }
      },
      Math.max(1, Math.floor(scheduler.options.leaseTtlMs / 3)),
    );

    let rawAggregate: unknown;
    try {
      rawAggregate = await this.options.validator.evaluate(
        request.validator,
        context,
        validatorController.signal,
      );
    } catch (cause) {
      if (heartbeatFailure !== undefined) {
        await this.restore(workspace, previousHead, picked.commit, cause);
        throw new IntegrationError('lease-lost', 'the task lease was lost during validation', {
          cause: heartbeatFailure,
        });
      }
      await this.restore(workspace, previousHead, picked.commit, cause);
      if (isAborted(signal) || errorCode(cause) === 'aborted') {
        throw new IntegrationError('aborted', 'the aggregate validator was cancelled', { cause });
      }
      throw new IntegrationError('validator-failed', 'the aggregate validator failed', { cause });
    } finally {
      heartbeatStopped = true;
      clearInterval(heartbeatTimer);
      signal.removeEventListener('abort', forwardAbort);
    }
    if (heartbeatFailure !== undefined) {
      await this.restore(workspace, previousHead, picked.commit, undefined);
      throw new IntegrationError('lease-lost', 'the task lease was lost during validation', {
        cause: heartbeatFailure,
      });
    }
    if (isAborted(signal)) {
      await this.restore(workspace, previousHead, picked.commit, undefined);
      throw new IntegrationError('aborted', 'integration was cancelled after validation');
    }

    const parsedAggregate = evidenceSchema.safeParse(rawAggregate);
    if (!parsedAggregate.success) {
      await this.restore(workspace, previousHead, picked.commit, undefined);
      throw new IntegrationError(
        'validator-failed',
        'the aggregate validator returned invalid evidence',
      );
    }
    const aggregate = parsedAggregate.data;
    if (
      aggregate.status !== 'pass' ||
      aggregate.runId !== scheduler.runId ||
      aggregate.taskId !== request.taskId ||
      aggregate.repoBase !== worktree.base ||
      aggregate.planRevision !== request.planRevision ||
      aggregate.resultCommit !== picked.commit
    ) {
      await this.restore(workspace, previousHead, picked.commit, undefined);
      throw new IntegrationError(
        'validator-failed',
        'the aggregate validator did not produce passing evidence for this task',
      );
    }

    if (isAborted(signal)) {
      await this.restore(workspace, previousHead, picked.commit, undefined);
      throw new IntegrationError('aborted', 'integration was cancelled before evidence recording');
    }
    let completed: Task;
    let aggregateEvidenceId: string | undefined;
    const recordEvidence = this.options.evidence.recordEvidence?.bind(this.options.evidence);
    if (recordEvidence !== undefined) {
      try {
        const record = await recordEvidence({
          evidence: aggregate,
          source: request.source,
          validator: { identity: this.options.validatorIdentity ?? 'integration-validator' },
        });
        aggregateEvidenceId = record.evidenceId;
      } catch (cause) {
        await this.restore(workspace, previousHead, picked.commit, cause);
        throw new IntegrationError(
          'evidence-unsatisfied',
          'the aggregate evidence could not be recorded',
          { cause },
        );
      }
    }
    if (isAborted(signal)) {
      await this.restore(workspace, previousHead, picked.commit, undefined);
      throw new IntegrationError('aborted', 'integration was cancelled before completion');
    }
    const completedEvidenceIds =
      aggregateEvidenceId === undefined ? evidenceIds : [...evidenceIds, aggregateEvidenceId];
    try {
      completed = scheduler.complete(
        request.taskId,
        request.owner,
        fencingToken,
        completedEvidenceIds,
      );
    } catch (cause) {
      await this.restore(workspace, previousHead, picked.commit, cause);
      if (
        isSchedulerError(cause) &&
        (cause.code === 'lease-invalid' || cause.code === 'not-ready')
      ) {
        throw new IntegrationError('lease-lost', 'the task lease was lost before completion', {
          cause,
        });
      }
      throw new IntegrationError('integration-io', 'the scheduler could not complete the task', {
        cause,
      });
    }

    await this.cleanCompleted(workspace, picked.commit);

    return {
      taskId: request.taskId,
      worktreeId: request.worktreeId,
      inputCommit: request.resultCommit,
      integrationPath: workspace.path,
      integrationCommit: picked.commit,
      evidenceIds: completedEvidenceIds,
      aggregate,
      ...(aggregateEvidenceId === undefined ? {} : { aggregateEvidenceId }),
      completedTask: completed,
    };
  }

  private assertLease(task: Task, request: IntegrationRequest): void {
    const lease = task.lease;
    if (
      lease === undefined ||
      lease.owner !== request.owner ||
      lease.fencingToken !== request.fencingToken
    ) {
      throw new IntegrationError('lease-lost', 'the task lease is not held by this integration');
    }
    if (Date.parse(lease.expiresAt) <= this.clock.now().getTime()) {
      throw new IntegrationError('lease-lost', 'the task lease has expired');
    }
  }

  private async loadWorktree(request: IntegrationRequest): Promise<WorktreeRecord> {
    let worktree: WorktreeRecord;
    try {
      worktree = await this.options.worktrees.load(request.worktreeId);
    } catch (cause) {
      throw worktreeFailure(cause);
    }
    if (
      worktree.runId !== this.options.scheduler.runId ||
      worktree.taskId !== request.taskId ||
      worktree.status !== 'ready'
    ) {
      throw new IntegrationError(
        'worktree-invalid',
        'the worktree does not belong to this run and task',
      );
    }
    return worktree;
  }

  private async verifyScope(
    request: IntegrationRequest,
    worktree: WorktreeRecord,
  ): Promise<WorktreeScope> {
    let scope: WorktreeScope;
    try {
      scope = await this.options.worktrees.verifyScope(request.worktreeId, request.resultCommit);
    } catch (cause) {
      throw worktreeFailure(cause);
    }
    let status: GitStatus;
    try {
      status = await this.options.git.status(worktree.path);
    } catch (cause) {
      throw new IntegrationError('worktree-invalid', 'the worker checkout is unreadable', {
        cause,
      });
    }
    if (
      !status.clean ||
      status.head !== request.resultCommit ||
      scope.head !== request.resultCommit
    ) {
      throw new IntegrationError('scope-violation', 'the worker checkout is not a clean result');
    }
    if (scope.base !== worktree.base) {
      throw new IntegrationError('base-mismatch', 'the scope base changed');
    }
    return scope;
  }

  private async verifyEvidence(
    request: IntegrationRequest,
    worktree: WorktreeRecord,
  ): Promise<readonly string[]> {
    for (const evidenceId of request.evidenceIds) {
      let record: ValidationRecord;
      try {
        record = await this.options.evidence.readRecord(evidenceId, request.source);
      } catch (cause) {
        throw evidenceFailure(cause, evidenceId);
      }
      if (record.evidenceId !== evidenceId) {
        throw new IntegrationError('evidence-unsatisfied', 'evidence identity does not match');
      }
      if (this.isStale(record, request.source)) {
        throw new IntegrationError('evidence-stale', 'evidence is not bound to the current source');
      }
      if (
        record.runId !== this.options.scheduler.runId ||
        record.taskId !== request.taskId ||
        record.repoBase !== worktree.base ||
        record.planRevision !== request.planRevision ||
        record.status !== 'pass'
      ) {
        throw new IntegrationError(
          'evidence-unsatisfied',
          'evidence is not a passing record for this task and base',
        );
      }
      if (record.resultCommit !== undefined && record.resultCommit !== request.resultCommit) {
        throw new IntegrationError(
          'evidence-unsatisfied',
          'evidence is bound to a different result commit',
        );
      }
    }
    return [...request.evidenceIds];
  }

  private isStale(record: ValidationRecord, source: EvidenceSource): boolean {
    return record.sourceRevision !== source.revision || record.sourceHash !== source.lastEventHash;
  }

  private async ensureWorkspace(
    request: IntegrationRequest,
    worktree: WorktreeRecord,
    signal: AbortSignal,
  ): Promise<IntegrationWorkspace> {
    const branch = omdBranchSchema.safeParse(`omd/integration-${this.options.scheduler.runId}`);
    if (!branch.success) {
      throw new IntegrationError('invalid-input', 'the integration branch is invalid');
    }
    const spec: IntegrationWorkspaceSpec = {
      schemaVersion: SCHEMA_VERSION,
      runId: this.options.scheduler.runId,
      repositoryRoot: worktree.repositoryRoot,
      path: path.join(this.options.integrationRoot, `run-${this.options.scheduler.runId}`),
      branch: branch.data,
      base: worktree.base,
    };
    let workspace: IntegrationWorkspace;
    try {
      workspace = await this.options.workspaces.ensure(spec, signal);
    } catch (cause) {
      const failure = portFailure(cause, 'integration workspace');
      if (failure.code === 'integration-io' || failure.code === 'integration-conflict') {
        this.broken = failure.message;
      }
      throw failure;
    }
    this.workspace = workspace;
    return workspace;
  }

  private async restore(
    workspace: IntegrationWorkspace,
    target: string,
    observedHead: string,
    cause: unknown,
  ): Promise<void> {
    try {
      const status = await this.options.git.reset({
        worktree: workspace.path,
        commit: target,
        expectedHead: observedHead,
      });
      if (status.head !== target || !status.clean) {
        throw new Error('reset did not restore a clean integration head');
      }
    } catch (rollback) {
      const detail = describe(rollback);
      this.broken = `integration rollback failed: ${detail}`;
      throw new IntegrationError(
        'rollback-failed',
        'the integration checkout could not be rolled back and is blocked',
        { cause: cause === undefined ? rollback : new AggregateError([cause, rollback], detail) },
      );
    }
  }

  /**
   * The completed merge stays in the integration branch, but the checkout itself must be clean
   * before the next task is picked. A failure leaves the leader blocked rather than silently
   * integrating the next task on top of validator output.
   */
  private async cleanCompleted(workspace: IntegrationWorkspace, head: string): Promise<void> {
    try {
      const status = await this.options.git.reset({
        worktree: workspace.path,
        commit: head,
        expectedHead: head,
      });
      if (status.head !== head || !status.clean) {
        throw new Error('completed checkout is not clean');
      }
    } catch (cause) {
      this.broken = `completed integration cleanup failed: ${describe(cause)}`;
    }
  }
}
