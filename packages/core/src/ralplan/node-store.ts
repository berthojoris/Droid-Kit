import { randomUUID } from 'node:crypto';
import { open, lstat, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { planIdSchema } from '../domain/index.js';
import {
  PlanError,
  NodePlanStore,
  createPlanRevision,
  parsePlanArtifact,
  type PlanArtifact,
} from '../planning/index.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { assertPathInside, isAbsoluteHostPath, realPathInside } from '../platform/paths.js';
import { canonicalJson, sha256Hex } from '../state/canonical.js';

import {
  createRalplan,
  parseRalplanSession,
  parseRalplanReceipt,
  recordRalplanReview,
  reviseRalplan,
} from './engine.js';
import { RalplanError } from './errors.js';
import {
  ralplanArtifacts,
  ralplanIterationArtifacts,
  ralplanReceiptPath,
  type RalplanIterationArtifacts,
} from './paths.js';
import type { RalplanReviewReceipt, RalplanSession, RalplanStartInput } from './types.js';

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
};

const mapPlanFailure = (error: unknown): RalplanError => {
  if (error instanceof RalplanError) return error;
  if (error instanceof PlanError) {
    return new RalplanError(
      error.code === 'invalid-input' ? 'invalid-input' : 'state-invalid',
      error.message,
      error.path,
    );
  }
  return new RalplanError('state-invalid', 'plan store operation failed');
};

export interface NodeRalplanStoreOptions {
  readonly planStore?: NodePlanStore;
  readonly newSessionId?: () => string;
  readonly newReceiptId?: () => string;
}

/**
 * Review state and exact plan snapshots live under `.dk/plans/<planId>/ralplan/`. The plan root
 * is advanced only when a revision is accepted; old snapshots and receipts are never overwritten.
 */
export class NodeRalplanStore {
  readonly projectRoot: string;
  private readonly planStore: NodePlanStore;
  private readonly newSessionId: () => string;
  private readonly newReceiptId: () => string;

  constructor(projectRoot: string, options: NodeRalplanStoreOptions = {}) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new RalplanError('invalid-input', 'projectRoot must be an absolute path');
    }
    this.projectRoot = path.normalize(projectRoot);
    this.planStore = options.planStore ?? new NodePlanStore(this.projectRoot);
    this.newSessionId = options.newSessionId ?? (() => randomUUID());
    this.newReceiptId = options.newReceiptId ?? (() => `rvp-${randomUUID()}`);
  }

  private async verifyDirectory(directory: string, label: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(directory);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new RalplanError('state-invalid', `${label} not found`, directory);
      }
      throw new RalplanError('io', `cannot inspect ${label}`, directory);
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new RalplanError('state-invalid', `${label} is not a real directory`, directory);
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new RalplanError(
        'state-invalid',
        `${label} resolves outside the project root`,
        directory,
      );
    }
  }

  private async ensureOneDirectory(directory: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(directory);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') {
        throw new RalplanError('io', 'cannot inspect ralplan directory', directory);
      }
      try {
        await mkdir(directory);
      } catch {
        throw new RalplanError('io', 'cannot create ralplan directory', directory);
      }
      try {
        stats = await lstat(directory);
      } catch {
        throw new RalplanError('io', 'cannot inspect ralplan directory', directory);
      }
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new RalplanError('state-invalid', 'ralplan path is not a real directory', directory);
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new RalplanError(
        'state-invalid',
        'ralplan directory resolves outside the project root',
        directory,
      );
    }
  }

  private async ensureDirectory(directory: string): Promise<void> {
    assertPathInside(this.projectRoot, directory);
    await this.verifyDirectory(this.projectRoot, 'project root');
    let current = this.projectRoot;
    for (const segment of path
      .relative(this.projectRoot, directory)
      .split(/[\\/]/)
      .filter((part) => part.length > 0)) {
      current = path.join(current, segment);
      await this.ensureOneDirectory(current);
    }
  }

  private async readRegularFile(target: string, label: string): Promise<string> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(target);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new RalplanError('state-invalid', `${label} not found`, target);
      }
      throw new RalplanError('io', `cannot inspect ${label}`, target);
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new RalplanError('state-invalid', `${label} is not a regular file`, target);
    }
    try {
      return await readFile(target, 'utf8');
    } catch {
      throw new RalplanError('io', `cannot read ${label}`, target);
    }
  }

  private async writeNewFile(target: string, contents: string, label: string): Promise<void> {
    let handle;
    try {
      handle = await open(target, 'wx');
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        throw new RalplanError('record-exists', `${label} already exists`, target);
      }
      throw new RalplanError('io', `cannot create ${label}`, target);
    }
    try {
      await handle.write(contents);
      await handle.sync();
    } catch {
      await handle.close().catch(() => undefined);
      throw new RalplanError('io', `cannot write ${label}`, target);
    }
    await handle.close().catch(() => undefined);
  }

  private async writePlanSnapshot(
    artifacts: RalplanIterationArtifacts,
    plan: RalplanSession['plan'],
    markdown: string,
  ): Promise<void> {
    await this.ensureDirectory(artifacts.directory);
    await writeFileAtomic(artifacts.planMarkdownPath, markdown);
    await writeFileAtomic(artifacts.planRecordPath, `${JSON.stringify(plan, null, 2)}\n`);
  }

  private async readPlanSnapshot(
    session: RalplanSession,
    iteration: RalplanSession['iterations'][number],
  ): Promise<void> {
    const artifacts = ralplanIterationArtifacts(this.projectRoot, session.planId, iteration.index);
    if (iteration.snapshotPath !== artifacts.planMarkdownPath) {
      throw new RalplanError('state-invalid', 'plan snapshot path does not match the project root');
    }
    const markdown = await this.readRegularFile(artifacts.planMarkdownPath, 'plan snapshot');
    if (sha256Hex(markdown) !== iteration.planSha256) {
      throw new RalplanError('state-invalid', 'plan snapshot digest does not match');
    }
    const recordText = await this.readRegularFile(artifacts.planRecordPath, 'plan snapshot record');
    let raw: unknown;
    try {
      raw = JSON.parse(recordText);
    } catch {
      throw new RalplanError('state-invalid', 'plan snapshot record is not JSON');
    }
    let snapshotPlan: PlanArtifact;
    try {
      snapshotPlan = parsePlanArtifact(raw);
    } catch {
      throw new RalplanError('state-invalid', 'plan snapshot record is invalid');
    }
    if (
      snapshotPlan.plan.planId !== session.planId ||
      snapshotPlan.plan.runId !== session.runId ||
      snapshotPlan.plan.revision !== iteration.planRevision ||
      snapshotPlan.plan.sha256 !== iteration.planSha256 ||
      snapshotPlan.plan.path !== session.plan.plan.path
    ) {
      throw new RalplanError('state-invalid', 'plan snapshot record does not match the iteration');
    }
  }

  private async verifyReceiptFiles(session: RalplanSession): Promise<void> {
    for (const iteration of session.iterations) {
      const artifacts = ralplanIterationArtifacts(
        this.projectRoot,
        session.planId,
        iteration.index,
      );
      const receipts: readonly [
        RalplanReviewReceipt | undefined,
        Parameters<typeof ralplanReceiptPath>[1],
      ][] = [
        [iteration.userDraft, 'user-draft'],
        [iteration.architect, 'architect'],
        [iteration.critic, 'critic'],
        [iteration.userFinal, 'user-final'],
      ];
      for (const [receipt, role] of receipts) {
        if (receipt === undefined) continue;
        const text = await this.readRegularFile(
          ralplanReceiptPath(artifacts, role),
          `${role} review receipt`,
        );
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch {
          throw new RalplanError('state-invalid', `${role} review receipt is not JSON`);
        }
        const parsed = parseRalplanReceipt(raw);
        if (parsed.receiptSha256 !== receipt.receiptSha256) {
          throw new RalplanError('state-invalid', `${role} review receipt does not match state`);
        }
      }
    }
  }

  private async verifyRootPlan(session: RalplanSession): Promise<void> {
    let root: PlanArtifact;
    try {
      root = await this.planStore.load(session.planId);
    } catch (error) {
      throw mapPlanFailure(error);
    }
    if (
      root.plan.revision !== session.plan.plan.revision ||
      root.plan.sha256 !== session.plan.plan.sha256 ||
      root.plan.path !== session.plan.plan.path ||
      root.plan.runId !== session.plan.plan.runId
    ) {
      throw new RalplanError('stale-receipt', 'root plan changed outside the ralplan session');
    }
  }

  private async loadChecked(planId: string): Promise<RalplanSession> {
    const parsedId = planIdSchema.safeParse(planId);
    if (!parsedId.success) {
      throw new RalplanError('invalid-input', 'plan id must be an opaque DroidKit id');
    }
    const artifacts = ralplanArtifacts(this.projectRoot, parsedId.data);
    await this.verifyDirectory(artifacts.directory, 'ralplan directory');
    const text = await this.readRegularFile(artifacts.sessionPath, 'ralplan session');
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new RalplanError('state-invalid', 'ralplan session is not JSON');
    }
    const session = parseRalplanSession(raw);
    if (session.planId !== parsedId.data) {
      throw new RalplanError('state-invalid', 'ralplan session plan id does not match its path');
    }
    await this.verifyRootPlan(session);
    for (const iteration of session.iterations) {
      await this.readPlanSnapshot(session, iteration);
    }
    await this.verifyReceiptFiles(session);
    return session;
  }

  private async writeSession(session: RalplanSession): Promise<void> {
    const artifacts = ralplanArtifacts(this.projectRoot, session.planId);
    await this.ensureDirectory(artifacts.directory);
    await writeFileAtomic(artifacts.sessionPath, `${JSON.stringify(session, null, 2)}\n`);
  }

  async start(
    planId: string,
    input: Omit<RalplanStartInput, 'planId'>,
    now: Date,
  ): Promise<RalplanSession> {
    const parsedId = planIdSchema.safeParse(planId);
    if (!parsedId.success) {
      throw new RalplanError('invalid-input', 'plan id must be an opaque DroidKit id');
    }
    let plan: PlanArtifact;
    try {
      plan = await this.planStore.load(parsedId.data);
    } catch (error) {
      throw mapPlanFailure(error);
    }
    let markdown: string;
    try {
      markdown = await this.readRegularFile(plan.plan.path, 'plan markdown');
    } catch (error) {
      if (error instanceof RalplanError) throw error;
      throw new RalplanError('io', 'cannot read plan markdown');
    }
    let created: ReturnType<typeof createRalplan>;
    try {
      created = createRalplan(
        this.projectRoot,
        plan,
        markdown,
        { ...input, planId: parsedId.data },
        now,
        this.newSessionId,
      );
    } catch (error) {
      if (error instanceof RalplanError) throw error;
      throw mapPlanFailure(error);
    }
    const artifacts = ralplanArtifacts(this.projectRoot, parsedId.data);
    try {
      await lstat(artifacts.sessionPath);
      throw new RalplanError(
        'record-exists',
        'ralplan session already exists',
        artifacts.sessionPath,
      );
    } catch (error) {
      if (error instanceof RalplanError) throw error;
      if (errorCode(error) !== 'ENOENT') {
        throw new RalplanError('io', 'cannot inspect ralplan session', artifacts.sessionPath);
      }
    }
    try {
      const iteration = created.session.iterations[0];
      if (iteration === undefined)
        throw new RalplanError('state-invalid', 'initial iteration missing');
      await this.writePlanSnapshot(
        ralplanIterationArtifacts(this.projectRoot, parsedId.data, iteration.index),
        created.session.plan,
        markdown,
      );
      await this.writeSession(created.session);
    } catch (error) {
      if (error instanceof RalplanError) throw error;
      throw new RalplanError('io', 'cannot persist ralplan session');
    }
    return created.session;
  }

  async load(planId: string): Promise<RalplanSession> {
    return this.loadChecked(planId);
  }

  async recordReview(
    planId: string,
    input: unknown,
    now: Date,
  ): Promise<{ readonly session: RalplanSession; readonly receipt: RalplanReviewReceipt }> {
    const session = await this.loadChecked(planId);
    const recorded = recordRalplanReview(session, input, now, this.newReceiptId);
    const iteration = recorded.session.iterations[recorded.session.currentIteration - 1];
    if (iteration === undefined) {
      throw new RalplanError('state-invalid', 'current iteration is missing');
    }
    const artifacts = ralplanIterationArtifacts(this.projectRoot, planId, iteration.index);
    await this.ensureDirectory(artifacts.directory);
    const receiptPath = ralplanReceiptPath(artifacts, recorded.receipt.role);
    await this.writeNewFile(
      receiptPath,
      `${canonicalJson(recorded.receipt)}\n`,
      `${recorded.receipt.role} review receipt`,
    );
    try {
      await this.writeSession(recorded.session);
    } catch (error) {
      if (error instanceof RalplanError) throw error;
      throw new RalplanError('io', 'cannot persist ralplan review');
    }
    return recorded;
  }

  async revise(planId: string, draft: unknown, now: Date): Promise<RalplanSession> {
    const session = await this.loadChecked(planId);
    let revised: ReturnType<typeof createPlanRevision>;
    try {
      revised = createPlanRevision(session.plan, draft, this.projectRoot, now);
    } catch (error) {
      throw mapPlanFailure(error);
    }
    let nextSession: RalplanSession;
    try {
      nextSession = reviseRalplan(
        session,
        revised.artifact,
        revised.markdown,
        this.projectRoot,
        now,
      ).session;
    } catch (error) {
      if (error instanceof RalplanError) throw error;
      throw new RalplanError('state-invalid', 'cannot revise ralplan');
    }
    const nextIteration = nextSession.iterations[nextSession.currentIteration - 1];
    if (nextIteration === undefined) {
      throw new RalplanError('state-invalid', 'revised iteration is missing');
    }
    try {
      await this.writePlanSnapshot(
        ralplanIterationArtifacts(this.projectRoot, planId, nextIteration.index),
        nextSession.plan,
        revised.markdown,
      );
      await this.planStore.save(revised.artifact, revised.markdown);
    } catch (error) {
      if (error instanceof RalplanError) throw error;
      throw mapPlanFailure(error);
    }
    await this.writeSession(nextSession);
    return nextSession;
  }
}
