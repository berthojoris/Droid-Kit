import { lstat } from 'node:fs/promises';
import path from 'node:path';

import { planIdSchema } from '../domain/index.js';
import { isAbsoluteHostPath } from '../platform/paths.js';
import { PlanError, NodePlanStore } from '../planning/index.js';
import { RalplanError, NodeRalplanStore, ralplanArtifacts } from '../ralplan/index.js';
import { ResearchError, NodeResearchStore } from '../research/index.js';

import { buildPlanCard } from './engine.js';
import { PlanningConformanceError } from './errors.js';
import type { PlanCard } from './types.js';

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
};

const mapStoreFailure = (error: unknown): PlanningConformanceError => {
  if (error instanceof PlanningConformanceError) return error;
  if (
    error instanceof PlanError ||
    error instanceof RalplanError ||
    error instanceof ResearchError
  ) {
    return new PlanningConformanceError(
      error.code === 'invalid-input' ? 'invalid-input' : 'state-invalid',
      error.message,
      error.path,
    );
  }
  return new PlanningConformanceError('state-invalid', 'planning store operation failed');
};

export interface PlanCardBuildOptions {
  readonly researchId?: string;
  readonly branchPolicy: unknown;
}

export interface NodePlanCardStoreOptions {
  readonly planStore?: NodePlanStore;
  readonly ralplanStore?: NodeRalplanStore;
  readonly researchStore?: NodeResearchStore;
}

/**
 * Composes a read-only review card from a persisted plan, its optional Ralplan session and an
 * optional research artifact. It never writes, creates a worktree or invokes Git.
 */
export class NodePlanCardStore {
  readonly projectRoot: string;
  private readonly planStore: NodePlanStore;
  private readonly ralplanStore: NodeRalplanStore;
  private readonly researchStore: NodeResearchStore;

  constructor(projectRoot: string, options: NodePlanCardStoreOptions = {}) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new PlanningConformanceError('invalid-input', 'projectRoot must be an absolute path');
    }
    this.projectRoot = path.normalize(projectRoot);
    this.planStore = options.planStore ?? new NodePlanStore(this.projectRoot);
    this.ralplanStore = options.ralplanStore ?? new NodeRalplanStore(this.projectRoot);
    this.researchStore = options.researchStore ?? new NodeResearchStore(this.projectRoot);
  }

  private async loadOptionalSession(
    planId: string,
  ): Promise<Awaited<ReturnType<NodeRalplanStore['load']>> | undefined> {
    const artifacts = ralplanArtifacts(this.projectRoot, planId);
    try {
      await lstat(artifacts.sessionPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return undefined;
      throw new PlanningConformanceError('state-invalid', 'cannot inspect ralplan session');
    }
    try {
      return await this.ralplanStore.load(planId);
    } catch (error) {
      throw mapStoreFailure(error);
    }
  }

  async build(planId: string, options: PlanCardBuildOptions): Promise<PlanCard> {
    const parsedId = planIdSchema.safeParse(planId);
    if (!parsedId.success) {
      throw new PlanningConformanceError('invalid-input', 'plan id must be an opaque DroidKit id');
    }
    let document: Awaited<ReturnType<NodePlanStore['loadDocument']>>;
    try {
      document = await this.planStore.loadDocument(parsedId.data);
    } catch (error) {
      throw mapStoreFailure(error);
    }
    const session = await this.loadOptionalSession(parsedId.data);
    let research: Awaited<ReturnType<NodeResearchStore['load']>> | undefined;
    if (options.researchId !== undefined) {
      try {
        research = await this.researchStore.load(options.researchId);
      } catch (error) {
        throw mapStoreFailure(error);
      }
    }
    try {
      return buildPlanCard({
        plan: document.artifact,
        planMarkdown: document.markdown,
        ...(session === undefined ? {} : { ralplan: session }),
        ...(research === undefined ? {} : { research }),
        branchPolicy: options.branchPolicy,
      });
    } catch (error) {
      throw mapStoreFailure(error);
    }
  }
}
