import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import type {
  EvidenceRecordReader,
  EvidenceSource,
  ReviewRole,
  ReviewerReceipt,
  ValidationRecord,
} from '../evidence/index.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { assertPathInside, isAbsoluteHostPath, realPathInside } from '../platform/paths.js';
import { canonicalJson, systemClock, type Clock } from '../state/index.js';

import {
  applyCheckpoint,
  applySteering,
  assertPlanBinding,
  buildCompletionRecord,
  createGoalRecord,
  goalStatusView,
  makeLedgerEntry,
  parseGoalRecord,
  parseLedgerEntry,
  type CreatedGoal,
} from './engine.js';
import { GoalError } from './errors.js';
import { goalArtifacts, type GoalArtifacts } from './paths.js';
import {
  completeGoalInputSchema,
  goalIdSchema,
  type CompleteGoalInput,
  type GoalLedgerEntry,
  type GoalLedgerPayload,
  type GoalRecord,
  type GoalStatusView,
} from './types.js';

export interface GoalEvidenceReader extends EvidenceRecordReader {
  readReceipt(evidenceId: string, role: ReviewRole): Promise<ReviewerReceipt>;
  assertReceiptBinding(
    record: ValidationRecord,
    receipt: ReviewerReceipt,
    expectedSource: EvidenceSource,
  ): void;
}

export interface NodeGoalStoreOptions {
  readonly evidence: GoalEvidenceReader;
  readonly clock?: Clock;
  readonly newGoalId?: () => string;
  /**
   * A read-only operator may inspect the verified revision without repairing a stale root
   * projection. The default keeps the existing repair-on-load behavior.
   */
  readonly repairProjection?: boolean;
}

export interface GoalStore {
  create(input: unknown): Promise<GoalRecord>;
  load(goalId: string): Promise<GoalRecord>;
  status(goalId: string): Promise<GoalStatusView>;
  checkpoint(input: unknown): Promise<GoalRecord>;
  steer(input: unknown): Promise<GoalRecord>;
  complete(input: unknown): Promise<GoalRecord>;
}

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
};

const goalIdInputSchema = z.looseObject({ goalId: goalIdSchema });

const invalidInput = (
  issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[],
): GoalError =>
  new GoalError(
    'invalid-input',
    issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; '),
  );

/**
 * The store needs only the goal id to load state; the engine validates the complete mutation
 * input after loading. This avoids parsing the same strict schema twice.
 */
const goalIdFrom = (raw: unknown): string => {
  const parsed = goalIdInputSchema.safeParse(raw);
  if (!parsed.success) throw invalidInput(parsed.error.issues);
  return parsed.data.goalId;
};

const completeInputFrom = (raw: unknown): CompleteGoalInput => {
  const parsed = completeGoalInputSchema.safeParse(raw);
  if (!parsed.success) throw invalidInput(parsed.error.issues);
  return parsed.data;
};

interface LoadedGoal {
  readonly goal: GoalRecord;
  readonly entries: readonly GoalLedgerEntry[];
  readonly artifacts: GoalArtifacts;
}

/**
 * A goal is a leader-owned, append-only ledger with an immutable revision snapshot per mutation.
 * The root `goal.json` is a convenience projection of the latest snapshot, never an authority over
 * it. The store writes only under `.omd/goals/<goalId>/`; evidence and source files are read-only.
 */
export class NodeGoalStore implements GoalStore {
  readonly projectRoot: string;
  private readonly evidence: GoalEvidenceReader;
  private readonly clock: Clock;
  private readonly newGoalId: () => string;
  private readonly repairProjection: boolean;

  constructor(projectRoot: string, options: NodeGoalStoreOptions) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new GoalError('invalid-input', 'projectRoot must be an absolute path');
    }
    this.projectRoot = path.normalize(projectRoot);
    this.evidence = options.evidence;
    this.clock = options.clock ?? systemClock;
    this.newGoalId = options.newGoalId ?? ((): string => `g-${randomUUID()}`);
    this.repairProjection = options.repairProjection ?? true;
  }

  private artifacts(goalId: string): GoalArtifacts {
    const artifacts = goalArtifacts(this.projectRoot, goalId);
    assertPathInside(this.projectRoot, artifacts.directory);
    return artifacts;
  }

  private async verifyDirectory(directory: string, label: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(directory);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new GoalError('goal-missing', `${label} not found`, { path: directory });
      }
      throw new GoalError('io', `cannot inspect ${label}`, { path: directory });
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new GoalError('state-invalid', `${label} is not a real directory`, {
        path: directory,
      });
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new GoalError('state-invalid', `${label} resolves outside the project root`, {
        path: directory,
      });
    }
  }

  private async verifyRegularFile(target: string, label: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(target);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new GoalError('goal-missing', `${label} not found`, { path: target });
      }
      throw new GoalError('io', `cannot inspect ${label}`, { path: target });
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new GoalError('state-invalid', `${label} is not a regular file`, { path: target });
    }
  }

  private async ensureOneDirectory(directory: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(directory);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') {
        throw new GoalError('io', 'cannot inspect goal directory', { path: directory });
      }
      try {
        await mkdir(directory);
      } catch {
        throw new GoalError('io', 'cannot create goal directory', { path: directory });
      }
      try {
        stats = await lstat(directory);
      } catch {
        throw new GoalError('io', 'cannot inspect goal directory', { path: directory });
      }
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new GoalError('state-invalid', 'goal path is not a real directory', {
        path: directory,
      });
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new GoalError('state-invalid', 'goal directory resolves outside the project root', {
        path: directory,
      });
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

  private async writeExclusive(target: string, contents: string): Promise<void> {
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    let created = false;
    try {
      handle = await open(target, 'wx');
      created = true;
      await handle.writeFile(contents, 'utf8');
      await handle.sync();
      await handle.close();
      handle = undefined;
    } catch (error) {
      if (handle !== undefined) await handle.close().catch(() => undefined);
      if (created) {
        // A partial immutable snapshot must not permanently mask the intended revision.
        await unlink(target).catch(() => undefined);
      }
      if (errorCode(error) === 'EEXIST') {
        throw new GoalError('state-invalid', 'goal revision already exists', { path: target });
      }
      throw new GoalError('io', 'cannot write goal revision', { path: target });
    }
  }

  private serializeGoal(goal: GoalRecord): string {
    return `${canonicalJson(goal)}\n`;
  }

  private serializeLedger(entries: readonly GoalLedgerEntry[]): string {
    return `${entries.map((entry) => canonicalJson(entry)).join('\n')}\n`;
  }

  private async readLedger(goalId: string, artifacts: GoalArtifacts): Promise<GoalLedgerEntry[]> {
    await this.verifyRegularFile(artifacts.ledgerPath, 'goal ledger');
    let text: string;
    try {
      text = await readFile(artifacts.ledgerPath, 'utf8');
    } catch {
      throw new GoalError('io', 'cannot read goal ledger', { path: artifacts.ledgerPath });
    }
    if (text.length === 0) throw new GoalError('state-invalid', 'goal ledger is empty');
    if (!text.endsWith('\n')) {
      throw new GoalError('state-invalid', 'goal ledger has an incomplete final line');
    }
    const lines = text.slice(0, -1).split('\n');
    if (lines.some((line) => line.length === 0)) {
      throw new GoalError('state-invalid', 'goal ledger has an empty entry');
    }
    const entries: GoalLedgerEntry[] = [];
    for (const line of lines) {
      let raw: unknown;
      try {
        raw = JSON.parse(line) as unknown;
      } catch {
        throw new GoalError('state-invalid', 'goal ledger contains malformed JSON');
      }
      entries.push(parseLedgerEntry(raw));
    }
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (entry === undefined) throw new GoalError('state-invalid', 'goal ledger is incomplete');
      if (entry.goalId !== goalId) {
        throw new GoalError('state-invalid', 'goal ledger belongs to another goal');
      }
      if (entry.seq !== index + 1 || entry.revision !== index + 1) {
        throw new GoalError('state-invalid', 'goal ledger sequence is not contiguous');
      }
      const previous = entries[index - 1];
      if (index === 0) {
        if (entry.previousEntrySha256 !== undefined) {
          throw new GoalError('state-invalid', 'the first ledger entry has a predecessor');
        }
      } else if (previous === undefined || entry.previousEntrySha256 !== previous.entrySha256) {
        throw new GoalError('state-invalid', 'goal ledger hash chain is broken');
      }
      if (previous !== undefined && Date.parse(entry.at) < Date.parse(previous.at)) {
        throw new GoalError('state-invalid', 'goal ledger timestamps go backwards');
      }
      if (entry.payload.type === 'completed' && index !== entries.length - 1) {
        throw new GoalError('state-invalid', 'a completed goal has later ledger entries');
      }
    }
    const last = entries[entries.length - 1];
    if (last === undefined) throw new GoalError('state-invalid', 'goal ledger is empty');
    return entries;
  }

  private async readRootText(artifacts: GoalArtifacts): Promise<string | undefined> {
    try {
      await this.verifyRegularFile(artifacts.recordPath, 'goal record');
    } catch (error) {
      if (error instanceof GoalError && error.code === 'goal-missing') return undefined;
      throw error;
    }
    try {
      return await readFile(artifacts.recordPath, 'utf8');
    } catch {
      throw new GoalError('io', 'cannot read goal record', { path: artifacts.recordPath });
    }
  }

  private async verifyRevisions(
    goalId: string,
    artifacts: GoalArtifacts,
    entries: readonly GoalLedgerEntry[],
  ): Promise<GoalRecord> {
    await this.verifyDirectory(artifacts.revisionsDirectory, 'goal revisions');
    let directoryEntries;
    try {
      directoryEntries = await readdir(artifacts.revisionsDirectory, { withFileTypes: true });
    } catch {
      throw new GoalError('io', 'cannot list goal revisions', {
        path: artifacts.revisionsDirectory,
      });
    }
    if (directoryEntries.some((entry) => !entry.isDirectory() || !/^\d{6}$/.test(entry.name))) {
      throw new GoalError('state-invalid', 'goal revisions contain an unexpected entry', {
        path: artifacts.revisionsDirectory,
      });
    }
    const names = directoryEntries.map((entry) => entry.name).sort();
    if (names.length !== entries.length) {
      throw new GoalError('state-invalid', 'goal revisions do not match the ledger');
    }
    let previous: GoalRecord | undefined;
    let latest: GoalRecord | undefined;
    let latestText: string | undefined;
    const verifiedTexts = new Set<string>();
    for (let index = 0; index < names.length; index += 1) {
      const name = names[index];
      if (name === undefined || name !== String(index + 1).padStart(6, '0')) {
        throw new GoalError('state-invalid', 'goal revision directories are not contiguous');
      }
      const revisionPath = artifacts.revisionPath(index + 1);
      const revisionDirectory = path.dirname(revisionPath);
      await this.verifyDirectory(revisionDirectory, 'goal revision directory');
      let revisionFiles;
      try {
        revisionFiles = await readdir(revisionDirectory, { withFileTypes: true });
      } catch {
        throw new GoalError('io', 'cannot list goal revision files', { path: revisionDirectory });
      }
      if (
        revisionFiles.length !== 1 ||
        revisionFiles[0]?.name !== 'goal.json' ||
        !revisionFiles[0].isFile()
      ) {
        throw new GoalError('state-invalid', 'goal revision directory has unexpected files', {
          path: revisionDirectory,
        });
      }
      await this.verifyRegularFile(revisionPath, 'goal revision snapshot');
      let text: string;
      try {
        text = await readFile(revisionPath, 'utf8');
      } catch {
        throw new GoalError('io', 'cannot read goal revision', { path: revisionPath });
      }
      let raw: unknown;
      try {
        raw = JSON.parse(text) as unknown;
      } catch {
        throw new GoalError('state-invalid', 'goal revision is not valid JSON');
      }
      const snapshot = parseGoalRecord(raw);
      const entry = entries[index];
      if (
        entry === undefined ||
        snapshot.revision !== index + 1 ||
        snapshot.goalId !== goalId ||
        snapshot.recordSha256 !== entry.goalSha256 ||
        entry.revision !== index + 1 ||
        entry.at !== snapshot.updatedAt
      ) {
        throw new GoalError('state-invalid', 'goal revision does not match the ledger');
      }
      if (previous === undefined && snapshot.previousRevisionSha256 !== undefined) {
        throw new GoalError('state-invalid', 'the first revision has a predecessor');
      }
      if (previous !== undefined && snapshot.previousRevisionSha256 !== previous.recordSha256) {
        throw new GoalError('state-invalid', 'goal revision chain is broken');
      }
      previous = snapshot;
      latest = snapshot;
      latestText = text;
      verifiedTexts.add(text);
    }
    if (latest === undefined || latestText === undefined) {
      throw new GoalError('state-invalid', 'goal has no revision');
    }
    const last = entries[entries.length - 1];
    if (
      last === undefined ||
      last.goalSha256 !== latest.recordSha256 ||
      last.revision !== latest.revision ||
      last.at !== latest.updatedAt
    ) {
      throw new GoalError('state-invalid', 'goal record does not match the ledger head');
    }
    if ((latest.status === 'completed') !== (last.payload.type === 'completed')) {
      throw new GoalError('state-invalid', 'goal status does not match its completion entry');
    }

    const rootText = await this.readRootText(artifacts);
    if (rootText !== latestText) {
      // The root is a projection, not an authority. A crash after the ledger or a concurrent
      // reader may leave a prior verified snapshot (or no root) there; repair only those states.
      if (rootText !== undefined && !verifiedTexts.has(rootText)) {
        throw new GoalError('state-invalid', 'goal record is not a verified revision');
      }
      if (!this.repairProjection) {
        throw new GoalError('state-invalid', 'goal record projection is stale', {
          path: artifacts.recordPath,
        });
      }
      try {
        await writeFileAtomic(artifacts.recordPath, latestText);
      } catch {
        throw new GoalError('io', 'cannot repair the goal record projection', {
          path: artifacts.recordPath,
        });
      }
    }
    return latest;
  }

  private async loadState(goalId: string): Promise<LoadedGoal> {
    const artifacts = this.artifacts(goalId);
    await this.verifyDirectory(artifacts.directory, 'goal directory');
    let directoryEntries;
    try {
      directoryEntries = await readdir(artifacts.directory, { withFileTypes: true });
    } catch {
      throw new GoalError('io', 'cannot list goal directory', { path: artifacts.directory });
    }
    const allowed = new Set(['goal.json', 'ledger.jsonl', 'revisions']);
    const tempName = /^\.(?:goal\.json|ledger\.jsonl)\.[A-Za-z0-9_-]+\.tmp$/;
    for (const entry of directoryEntries) {
      if (!allowed.has(entry.name) && !tempName.test(entry.name)) {
        throw new GoalError('state-invalid', 'goal directory has unexpected files', {
          path: artifacts.directory,
        });
      }
    }
    const entries = await this.readLedger(goalId, artifacts);
    const goal = await this.verifyRevisions(goalId, artifacts, entries);
    return { goal, entries, artifacts };
  }

  private async persist(
    goal: GoalRecord,
    entries: readonly GoalLedgerEntry[],
    artifacts: GoalArtifacts,
    initial: boolean,
  ): Promise<void> {
    if (initial) {
      await this.ensureDirectory(path.dirname(artifacts.directory));
      try {
        await mkdir(artifacts.directory);
      } catch (error) {
        if (errorCode(error) === 'EEXIST') {
          throw new GoalError('goal-exists', 'goal already exists', { path: artifacts.directory });
        }
        throw new GoalError('io', 'cannot create goal directory', { path: artifacts.directory });
      }
      await this.ensureOneDirectory(artifacts.revisionsDirectory);
    } else {
      await this.verifyDirectory(artifacts.directory, 'goal directory');
      await this.verifyDirectory(artifacts.revisionsDirectory, 'goal revisions');
    }
    const revisionPath = artifacts.revisionPath(goal.revision);
    const revisionDirectory = path.dirname(revisionPath);
    try {
      await mkdir(revisionDirectory);
    } catch (error) {
      if (errorCode(error) === 'EEXIST') {
        throw new GoalError('state-invalid', 'goal revision already exists', {
          path: revisionDirectory,
        });
      }
      throw new GoalError('io', 'cannot create goal revision directory', {
        path: revisionDirectory,
      });
    }
    const serialized = this.serializeGoal(goal);
    await this.writeExclusive(revisionPath, serialized);
    try {
      await writeFileAtomic(artifacts.ledgerPath, this.serializeLedger(entries));
      await writeFileAtomic(artifacts.recordPath, serialized);
    } catch {
      throw new GoalError('io', 'cannot commit goal revision', { path: artifacts.directory });
    }
  }

  private nextEntry(
    goal: GoalRecord,
    entries: readonly GoalLedgerEntry[],
    payload: GoalLedgerPayload,
  ): GoalLedgerEntry {
    const previous = entries[entries.length - 1];
    return makeLedgerEntry({
      seq: entries.length + 1,
      goalId: goal.goalId,
      revision: goal.revision,
      at: goal.updatedAt,
      goalSha256: goal.recordSha256,
      payload,
      ...(previous === undefined ? {} : { previousEntrySha256: previous.entrySha256 }),
    });
  }

  private mapEvidenceFailure(error: unknown, missingCode: boolean): never {
    const code = errorCode(error);
    if (missingCode && (code === 'record-missing' || code === 'record-malformed')) {
      throw new GoalError('invalid-input', 'required evidence is missing or malformed');
    }
    if (code === 'stale-source') {
      throw new GoalError('stale-evidence', 'evidence is bound to another source revision');
    }
    if (code === 'record-tampered') {
      throw new GoalError('stale-evidence', 'evidence record failed validation');
    }
    throw new GoalError('io', 'cannot read goal evidence');
  }

  private async evidenceRecords(
    goal: GoalRecord,
    evidenceIds: readonly string[],
    taskId: string | undefined,
    finalOnly: boolean,
    requirePass: boolean,
  ): Promise<ValidationRecord[]> {
    const records: ValidationRecord[] = [];
    for (const evidenceId of evidenceIds) {
      let record: ValidationRecord;
      try {
        record = await this.evidence.readRecord(evidenceId, goal.evidenceSource);
      } catch (error) {
        const code = errorCode(error);
        if (
          finalOnly &&
          (code === 'record-missing' || code === 'record-malformed' || code === undefined)
        ) {
          throw new GoalError('gate-blocked', 'final evidence is missing or malformed', {
            blockers: ['final evidence is missing or malformed'],
          });
        }
        this.mapEvidenceFailure(error, true);
      }
      if (record.runId !== goal.runId || record.planRevision !== goal.plan.planRevision) {
        throw new GoalError('stale-evidence', 'evidence does not bind this goal and plan revision');
      }
      if (taskId !== undefined && record.taskId !== taskId) {
        throw new GoalError('invalid-input', 'evidence does not belong to the checkpoint task');
      }
      if (finalOnly && record.taskId !== undefined) {
        throw new GoalError('invalid-input', 'final evidence must be goal-scoped');
      }
      if (requirePass && record.status !== 'pass') {
        throw new GoalError('gate-blocked', 'goal evidence is not passing', {
          blockers: [`evidence ${evidenceId} is not pass`],
        });
      }
      if (requirePass && record.exitCode !== undefined && record.exitCode !== 0) {
        throw new GoalError('gate-blocked', 'goal evidence has a non-zero exit code', {
          blockers: [`evidence ${evidenceId} exited non-zero`],
        });
      }
      records.push(record);
    }
    return records;
  }

  private assertDistinctReviewers(
    goal: GoalRecord,
    reviewer: ReviewerReceipt,
    architect: ReviewerReceipt,
  ): void {
    const blockers: string[] = [];
    if (reviewer.reviewer.identity === architect.reviewer.identity) {
      blockers.push('code review and architecture review must use distinct reviewers');
    }
    if (
      reviewer.reviewer.identity === goal.createdBy.identity ||
      architect.reviewer.identity === goal.createdBy.identity
    ) {
      blockers.push('a completion reviewer cannot be the goal author');
    }
    if (blockers.length > 0) {
      throw new GoalError('gate-blocked', 'goal review independence is not satisfied', {
        blockers,
      });
    }
  }

  private async readApproval(
    goal: GoalRecord,
    record: ValidationRecord,
    role: ReviewRole,
  ): Promise<ReviewerReceipt> {
    let receipt: ReviewerReceipt;
    try {
      receipt = await this.evidence.readReceipt(record.evidenceId, role);
    } catch {
      throw new GoalError('gate-blocked', `independent ${role} approval is missing`, {
        blockers: [`${role} approval is missing`],
      });
    }
    if (receipt.role !== role) {
      throw new GoalError('gate-blocked', `${role} approval has the wrong role`, {
        blockers: [`${role} approval has the wrong role`],
      });
    }
    try {
      this.evidence.assertReceiptBinding(record, receipt, goal.evidenceSource);
    } catch {
      throw new GoalError('gate-blocked', `${role} approval is not bound to the evidence`, {
        blockers: [`${role} approval is stale or not bound`],
      });
    }
    if (receipt.verdict !== 'approve') {
      throw new GoalError('gate-blocked', `${role} did not approve the final evidence`, {
        blockers: [`${role} verdict is ${receipt.verdict}`],
      });
    }
    return receipt;
  }

  async create(input: unknown): Promise<GoalRecord> {
    const created: CreatedGoal = createGoalRecord(input, this.clock.now(), this.newGoalId);
    const artifacts = this.artifacts(created.goal.goalId);
    await this.persist(created.goal, [created.ledgerEntry], artifacts, true);
    return created.goal;
  }

  async load(goalId: string): Promise<GoalRecord> {
    return (await this.loadState(goalId)).goal;
  }

  async status(goalId: string): Promise<GoalStatusView> {
    return goalStatusView(await this.load(goalId));
  }

  async checkpoint(input: unknown): Promise<GoalRecord> {
    const goalId = goalIdFrom(input);
    const state = await this.loadState(goalId);
    const applied = applyCheckpoint(state.goal, input, this.clock.now());
    await this.evidenceRecords(
      state.goal,
      applied.evidenceIds,
      applied.taskId,
      false,
      applied.status === 'completed',
    );
    const entry = this.nextEntry(applied.goal, state.entries, applied.ledgerPayload);
    await this.persist(applied.goal, [...state.entries, entry], state.artifacts, false);
    return applied.goal;
  }

  async steer(input: unknown): Promise<GoalRecord> {
    const goalId = goalIdFrom(input);
    const state = await this.loadState(goalId);
    const applied = applySteering(state.goal, input, this.clock.now());
    const entry = this.nextEntry(applied.goal, state.entries, applied.ledgerPayload);
    await this.persist(applied.goal, [...state.entries, entry], state.artifacts, false);
    return applied.goal;
  }

  async complete(input: unknown): Promise<GoalRecord> {
    const completionInput = completeInputFrom(input);
    const state = await this.loadState(completionInput.goalId);
    const goal = state.goal;
    if (goal.status !== 'active') throw new GoalError('state-invalid', 'goal is not active');
    if (goal.revision !== completionInput.expectedRevision) {
      throw new GoalError(
        'state-invalid',
        `goal revision is ${String(goal.revision)}, not ${String(completionInput.expectedRevision)}`,
      );
    }
    assertPlanBinding(goal, completionInput.planCard);
    const blockers: string[] = [];
    const required = goal.tasks.filter((task) => task.status !== 'superseded');
    if (required.length === 0) blockers.push('goal has no required task');
    for (const task of required) {
      if (task.status !== 'completed') blockers.push(`task ${task.id} is ${task.status}`);
    }
    if (blockers.length > 0) {
      throw new GoalError('gate-blocked', 'goal tasks are not complete', { blockers });
    }
    for (const task of required) {
      if (task.evidenceIds.length === 0) blockers.push(`task ${task.id} has no evidence`);
    }
    if (blockers.length > 0) {
      throw new GoalError('gate-blocked', 'goal task evidence is incomplete', { blockers });
    }
    for (const task of required) {
      await this.evidenceRecords(goal, task.evidenceIds, task.id, false, true);
    }
    const finalIds = [
      completionInput.cleanupEvidenceId,
      completionInput.postCleanupVerificationEvidenceId,
      completionInput.finalVerificationEvidenceId,
      completionInput.codeReviewEvidenceId,
    ];
    if (new Set(finalIds).size !== 4) {
      throw new GoalError('gate-blocked', 'final evidence roles must be distinct', {
        blockers: ['cleanup, post-clean, final and review evidence must be distinct'],
      });
    }
    const records = await this.evidenceRecords(goal, finalIds, undefined, true, true);
    const cleanup = records[0];
    const postCleanup = records[1];
    const finalVerification = records[2];
    const codeReview = records[3];
    if (
      cleanup === undefined ||
      postCleanup === undefined ||
      finalVerification === undefined ||
      codeReview === undefined
    ) {
      throw new GoalError('gate-blocked', 'final evidence is incomplete');
    }
    if (
      Date.parse(postCleanup.startedAt) < Date.parse(cleanup.endedAt) ||
      Date.parse(finalVerification.startedAt) < Date.parse(postCleanup.endedAt) ||
      Date.parse(codeReview.startedAt) < Date.parse(finalVerification.endedAt)
    ) {
      throw new GoalError('gate-blocked', 'final evidence is out of order', {
        blockers: ['cleanup, post-clean, final and review evidence must be chronological'],
      });
    }
    const reviewer = await this.readApproval(goal, codeReview, 'reviewer');
    const architect = await this.readApproval(goal, codeReview, 'architecture-reviewer');
    this.assertDistinctReviewers(goal, reviewer, architect);
    const invariants = completionInput.architectureInvariants;
    if (invariants.length === 0) {
      throw new GoalError('gate-blocked', 'architecture invariants are missing', {
        blockers: ['at least one proved architecture invariant is required'],
      });
    }
    for (const invariant of invariants) {
      if (
        new Set([
          invariant.implementationEvidenceId,
          invariant.testEvidenceId,
          invariant.reviewEvidenceId,
        ]).size !== 3
      ) {
        throw new GoalError('gate-blocked', 'invariant evidence roles must be distinct', {
          blockers: ['implementation, test and review invariant evidence must be distinct'],
        });
      }
      await this.evidenceRecords(
        goal,
        [invariant.implementationEvidenceId, invariant.testEvidenceId, invariant.reviewEvidenceId],
        undefined,
        true,
        true,
      );
    }
    const completion = buildCompletionRecord(
      state.goal,
      completionInput,
      {
        reviewer: reviewer.reviewer,
        architect: architect.reviewer,
        codeReviewEvidenceSha256: codeReview.recordSha256,
      },
      this.clock.now(),
    );
    const entry = this.nextEntry(completion, state.entries, {
      type: 'completed',
      planCardSha256: goal.plan.cardSha256,
      cleanupEvidenceId: cleanup.evidenceId,
      postCleanupVerificationEvidenceId: postCleanup.evidenceId,
      finalVerificationEvidenceId: finalVerification.evidenceId,
      codeReviewEvidenceId: codeReview.evidenceId,
      reviewerIdentity: reviewer.reviewer.identity,
      architectIdentity: architect.reviewer.identity,
      invariantCount: invariants.length,
    });
    await this.persist(completion, [...state.entries, entry], state.artifacts, false);
    return completion;
  }
}
