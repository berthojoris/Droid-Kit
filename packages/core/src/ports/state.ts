import { z } from 'zod';

import { nonNegativeIntSchema, runIdSchema, workflowEventSchema } from '../domain/index.js';
import type { WorkflowEvent } from '../domain/index.js';
import type { RunProjection } from '../state/index.js';

/** Projection returned by the state facade; persisted snapshots remain a storage concern. */
export type StateView = RunProjection;

export interface StatePort {
  read(runId: string): Promise<StateView>;
  append(runId: string, expectedRevision: number, event: WorkflowEvent): Promise<number>;
}

export const stateReadRequestSchema = z.strictObject({ runId: runIdSchema });
export const stateAppendRequestSchema = z.strictObject({
  runId: runIdSchema,
  expectedRevision: nonNegativeIntSchema,
  event: workflowEventSchema,
});
export type StateAppendRequest = z.infer<typeof stateAppendRequestSchema>;
