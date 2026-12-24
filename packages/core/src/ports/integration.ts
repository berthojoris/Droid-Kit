import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  gitObjectIdSchema,
  runIdSchema,
} from '../domain/index.js';

import { branchNameSchema } from './git.js';

/**
 * A leader-owned checkout used to apply worker commits one at a time. `ensure` is idempotent
 * within one adapter lifetime; an existing checkout is never adopted after a restart, and this
 * is not a cross-process lock (T036 owns crash recovery and shared fencing).
 */
export const integrationWorkspaceSpecSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  runId: runIdSchema,
  repositoryRoot: absolutePathSchema,
  path: absolutePathSchema,
  branch: branchNameSchema,
  base: gitObjectIdSchema,
});
export type IntegrationWorkspaceSpec = z.infer<typeof integrationWorkspaceSpecSchema>;

export const integrationWorkspaceSchema = integrationWorkspaceSpecSchema.extend({
  head: gitObjectIdSchema,
});
export type IntegrationWorkspace = z.infer<typeof integrationWorkspaceSchema>;

export interface IntegrationWorkspacePort {
  ensure(spec: IntegrationWorkspaceSpec, signal: AbortSignal): Promise<IntegrationWorkspace>;
  close(workspace: IntegrationWorkspace, force: boolean): Promise<void>;
}
