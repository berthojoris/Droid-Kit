import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  EventJournal,
  JournalError,
  NodeJournalFs,
  workflowEventSchema,
  type Clock,
  type JournalFs,
  type RunStatus,
  type WorkflowEvent,
  type WorkflowEventDraft,
} from '../../src/index.js';

export const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
export const AT = '2024-05-01T10:00:00.000Z';

/** Registers temp roots so a failing assertion cannot leak directories between tests. */
export class TempRoots {
  private readonly roots: string[] = [];

  async create(prefix = 'omd-state-'): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), prefix));
    this.roots.push(root);
    return root;
  }

  async cleanup(): Promise<void> {
    const roots = this.roots.splice(0, this.roots.length);
    for (const root of roots) {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

export const fixedClock = (iso: string): Clock => ({ now: () => new Date(iso) });

export const sequentialEventIds = (): (() => string) => {
  let counter = 0;
  return () => {
    counter += 1;
    return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  };
};

export const openJournal = async (options: {
  readonly root: string;
  readonly fs?: JournalFs;
  readonly clock?: Clock;
  readonly newEventId?: () => string;
}): Promise<EventJournal> =>
  EventJournal.open({
    root: options.root,
    fs: options.fs ?? new NodeJournalFs(),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.newEventId === undefined ? {} : { newEventId: options.newEventId }),
  });

export const runCreatedDraft = (eventId?: string): WorkflowEventDraft => ({
  type: 'run.created',
  runId: RUN_ID,
  actor: 'leader',
  payload: {
    projectRoot: '/work/project',
    gitCommonDir: '/work/project/.git',
    worktreePath: '/work/project',
    stateRoot: '/work/project/.omd',
  },
  ...(eventId === undefined ? {} : { eventId }),
});

export const runTransitionDraft = (
  from: RunStatus,
  to: RunStatus,
  eventId?: string,
): WorkflowEventDraft => ({
  type: 'run.transitioned',
  runId: RUN_ID,
  actor: 'leader',
  payload: { from, to },
  ...(eventId === undefined ? {} : { eventId }),
});

export const taskCreatedDraft = (taskId: string): WorkflowEventDraft => ({
  type: 'task.created',
  runId: RUN_ID,
  actor: 'leader',
  payload: {
    task: {
      schemaVersion: 1,
      id: taskId,
      runId: RUN_ID,
      title: 'Wire the durable journal',
      description: 'Append events with fsync and rebuild the projection on open',
      role: 'executor',
      status: 'pending',
      dependencies: [],
      writePaths: ['packages/core/src/state/journal.ts'],
      acceptanceCriteria: ['revisions are contiguous from one'],
      priority: 1,
      attempts: 0,
      maxAttempts: 2,
      createdAt: AT,
      updatedAt: AT,
      evidenceIds: [],
    },
  },
});

export const planUpdatedDraft = (planRevision: number): WorkflowEventDraft => ({
  type: 'plan.updated',
  runId: RUN_ID,
  actor: 'leader',
  payload: {
    planId: 'plan-0001',
    planRevision,
    planSha256: '6cf124c075da213f83cb00ae3e60801a3c3bebfb290bc370814205a58d387738',
  },
});

export const evidenceRecordedDraft = (evidenceId: string): WorkflowEventDraft => ({
  type: 'evidence.recorded',
  runId: RUN_ID,
  actor: 'system',
  payload: { evidenceId, status: 'pass' },
});

export const workerStartedDraft = (agentId: string, taskId: string): WorkflowEventDraft => ({
  type: 'worker.started',
  runId: RUN_ID,
  actor: 'leader',
  payload: { agentId, taskId, backend: 'sdk' },
});

export const readJournalLines = async (path: string): Promise<readonly WorkflowEvent[]> => {
  const text = await readFile(path, 'utf8');
  const lines = text.endsWith('\n') ? text.split('\n').slice(0, -1) : text.split('\n');
  return lines.map((line) => workflowEventSchema.parse(JSON.parse(line) as unknown));
};

export const rejection = async (promise: Promise<unknown>): Promise<JournalError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof JournalError) return error;
    throw error;
  }
  throw new Error('expected the promise to reject with a JournalError');
};
