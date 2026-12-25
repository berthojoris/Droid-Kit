export * from './analyze/index.js';
export * from './analytics/index.js';
export * from './ask/index.js';
export * from './autopilot/index.js';
export * from './autoresearch/index.js';
export * from './code-intel/index.js';
export * from './conformance/index.js';
export * from './config/index.js';
export * from './design/index.js';
export * from './doctor/index.js';
export * from './domain/index.js';
export * from './evidence/index.js';
export * from './git-master/index.js';
export * from './goal/index.js';
export * from './hooks/index.js';
export * from './hud/index.js';
export * from './integration/index.js';
export * from './interview/index.js';
export * from './legacy/index.js';
export * from './mission/index.js';
export * from './notifications/index.js';
export * from './observability/index.js';
export * from './performance/index.js';
export * from './planning/index.js';
export * from './ralplan/index.js';
export * from './research/index.js';
export * from './review/index.js';
export * from './platform/index.js';
export * from './plugin/index.js';
export * from './recovery/index.js';
export * from './policy/index.js';
export * from './ports/index.js';
export * from './roles/index.js';
export * from './routing/index.js';
export * from './scheduler/index.js';
export * from './setup/index.js';
export * from './slop/index.js';
export * from './state/index.js';
export * from './supervision/index.js';
export * from './ultragoal/index.js';
export * from './ultraqa/index.js';
export * from './visual/index.js';
export * from './wiki/index.js';
export * from './workers/index.js';
export * from './workstreams/index.js';
export * from './worktrees/index.js';

export const CORE_VERSION = '0.0.0' as const;

export type BackendKind = 'sdk' | 'exec';

export type OmdErrorCode = 'invalid-input' | 'blocked' | 'cancelled' | 'timeout';

export interface OmdError {
  readonly code: OmdErrorCode;
  readonly message: string;
}
