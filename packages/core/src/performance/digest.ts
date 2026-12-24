import type { Sha256 } from '../domain/index.js';
import { canonicalJson, sha256Hex } from '../state/index.js';

import type {
  PerformanceBaselinePayload,
  PerformanceContract,
  PerformanceResultPayload,
  PerformanceWorkload,
} from './types.js';

/**
 * Contract identity deliberately excludes the run id, plan revision, worktree and timeout:
 * a baseline may be reused by a later run of the same project and workload, while changing
 * the project root, workload, metric or sampling invalidates it.
 */
export const performanceContractSha256 = (contract: PerformanceContract): Sha256 =>
  sha256Hex(
    canonicalJson({
      projectRoot: contract.context.projectRoot,
      workload: contract.workload,
      metric: contract.metric,
      sampling: contract.sampling,
    }),
  );

export const performanceWorkloadSha256 = (workload: PerformanceWorkload): Sha256 =>
  sha256Hex(canonicalJson(workload));

export const performanceBaselinePayloadSha256 = (payload: PerformanceBaselinePayload): Sha256 =>
  sha256Hex(canonicalJson(payload));

export const performanceResultPayloadSha256 = (payload: PerformanceResultPayload): Sha256 =>
  sha256Hex(canonicalJson(payload));
