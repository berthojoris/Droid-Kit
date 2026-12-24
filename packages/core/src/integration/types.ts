import { z } from 'zod';

import {
  agentIdSchema,
  evidenceIdSchema,
  gitObjectIdSchema,
  nonNegativeIntSchema,
  positiveIntSchema,
  taskIdSchema,
  type Evidence,
  type Task,
} from '../domain/index.js';
import {
  evidenceSourceSchema,
  type EvidenceRecordReader,
  type RecordEvidenceInput,
  type ValidationRecord,
} from '../evidence/registry.js';
import type { ClockPort, GitPort, ValidatorPort } from '../ports/index.js';
import type { IntegrationWorkspacePort } from '../ports/integration.js';
import { validatorSpecSchema } from '../ports/validator.js';
import type { Scheduler } from '../scheduler/engine.js';
import { worktreeIdSchema, type WorktreeRecord, type WorktreeScope } from '../worktrees/types.js';

export const integrationRequestSchema = z
  .strictObject({
    taskId: taskIdSchema,
    owner: agentIdSchema,
    fencingToken: positiveIntSchema,
    worktreeId: worktreeIdSchema,
    resultCommit: gitObjectIdSchema,
    planRevision: nonNegativeIntSchema,
    evidenceIds: z.array(evidenceIdSchema).min(1).max(256),
    source: evidenceSourceSchema,
    validator: validatorSpecSchema,
  })
  .refine(
    (request) => new Set(request.evidenceIds).size === request.evidenceIds.length,
    'evidenceIds must be unique',
  );
export type IntegrationRequest = z.infer<typeof integrationRequestSchema>;

export interface IntegrationWorktrees {
  load(worktreeId: string): Promise<WorktreeRecord>;
  verifyScope(worktreeId: string, result?: string): Promise<WorktreeScope>;
}

export interface IntegrationEvidenceReader extends EvidenceRecordReader {
  /** Optional immutable proof of the aggregate gate; a real registry implements this. */
  recordEvidence?(input: RecordEvidenceInput): Promise<ValidationRecord>;
}

export interface IntegrationLeaderOptions {
  readonly scheduler: Scheduler;
  readonly git: GitPort;
  readonly worktrees: IntegrationWorktrees;
  readonly workspaces: IntegrationWorkspacePort;
  readonly evidence: IntegrationEvidenceReader;
  readonly validator: ValidatorPort;
  /** Absolute directory below the repository root; each run gets a dedicated checkout. */
  readonly integrationRoot: string;
  readonly clock?: ClockPort;
  readonly validatorIdentity?: string;
}

export interface IntegrationResult {
  readonly taskId: string;
  readonly worktreeId: string;
  readonly inputCommit: string;
  readonly integrationPath: string;
  readonly integrationCommit: string;
  readonly evidenceIds: readonly string[];
  readonly aggregate: Evidence;
  readonly aggregateEvidenceId?: string;
  readonly completedTask: Task;
}
