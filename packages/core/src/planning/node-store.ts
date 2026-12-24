import { lstat, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  interviewArtifacts,
  NodeInterviewStore,
  type InterviewSession,
  type InterviewStore,
} from '../interview/index.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { assertPathInside, isAbsoluteHostPath, realPathInside } from '../platform/paths.js';
import { sha256Hex } from '../state/canonical.js';

import { assertPlanDigest, parsePlanArtifact } from './engine.js';
import { PlanError } from './errors.js';
import { planArtifacts } from './paths.js';
import type { PlanArtifact } from './types.js';

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
};

export interface PlanDocument {
  readonly artifact: PlanArtifact;
  readonly markdown: string;
}

export interface PlanStore {
  save(artifact: PlanArtifact, markdown: string): Promise<void>;
  load(planId: string): Promise<PlanArtifact>;
  loadDocument(planId: string): Promise<PlanDocument>;
}

/**
 * Persists one plan revision and its Markdown under `.omd/plans/<planId>/`. A source-interview
 * reference must resolve to a complete interview spec with the exact recorded digest. Plan
 * Markdown is written before the record so a crash cannot expose a record without its artifact.
 */
export class NodePlanStore implements PlanStore {
  readonly projectRoot: string;
  private readonly interviewStore: InterviewStore;

  constructor(projectRoot: string, interviewStore?: InterviewStore) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new PlanError('invalid-input', 'projectRoot must be an absolute path');
    }
    this.projectRoot = path.normalize(projectRoot);
    this.interviewStore = interviewStore ?? new NodeInterviewStore(this.projectRoot);
  }

  private async verifyDirectory(directory: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(directory);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new PlanError('state-invalid', 'plan directory not found', directory);
      }
      throw new PlanError('io', 'cannot inspect plan directory', directory);
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new PlanError('state-invalid', 'plan path is not a real directory', directory);
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new PlanError(
        'state-invalid',
        'plan directory resolves outside the project root',
        directory,
      );
    }
  }

  private async verifyRegularFile(target: string, label: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(target);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new PlanError('state-invalid', `${label} not found`, target);
      }
      throw new PlanError('io', `cannot inspect ${label}`, target);
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new PlanError('state-invalid', `${label} is not a regular file`, target);
    }
  }

  private async ensureOneDirectory(directory: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(directory);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') {
        throw new PlanError('io', 'cannot inspect plan directory', directory);
      }
      try {
        await mkdir(directory);
      } catch {
        throw new PlanError('io', 'cannot create plan directory', directory);
      }
      try {
        stats = await lstat(directory);
      } catch {
        throw new PlanError('io', 'cannot inspect plan directory', directory);
      }
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new PlanError('state-invalid', 'plan path is not a real directory', directory);
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new PlanError(
        'state-invalid',
        'plan directory resolves outside the project root',
        directory,
      );
    }
  }

  private async ensureDirectory(directory: string): Promise<void> {
    assertPathInside(this.projectRoot, directory);
    await this.verifyDirectory(this.projectRoot);
    let current = this.projectRoot;
    for (const segment of path
      .relative(this.projectRoot, directory)
      .split(/[\\/]/)
      .filter((part) => part.length > 0)) {
      current = path.join(current, segment);
      await this.ensureOneDirectory(current);
    }
  }

  private async verifySourceInterview(artifact: PlanArtifact): Promise<void> {
    const source = artifact.sourceInterview;
    if (source === undefined) return;
    let session: InterviewSession;
    try {
      session = await this.interviewStore.load(source.interviewId, source.parentSessionId);
    } catch {
      throw new PlanError('source-invalid', 'source interview cannot be loaded');
    }
    if (session.status !== 'complete' || session.spec === undefined) {
      throw new PlanError('source-invalid', 'source interview has no complete spec');
    }
    const expected = interviewArtifacts(this.projectRoot, source.interviewId);
    if (session.spec.path !== expected.specPath) {
      throw new PlanError('source-invalid', 'source interview spec path does not match');
    }
    if (session.spec.sha256 !== source.specSha256) {
      throw new PlanError('source-invalid', 'source interview spec digest does not match');
    }
    let specText: string;
    try {
      const stats = await lstat(expected.specPath);
      if (stats.isSymbolicLink() || !stats.isFile()) {
        throw new PlanError('source-invalid', 'source interview spec is not a regular file');
      }
      specText = await readFile(expected.specPath, 'utf8');
    } catch (error) {
      if (error instanceof PlanError) throw error;
      throw new PlanError('source-invalid', 'source interview spec cannot be read');
    }
    if (
      sha256Hex(specText) !== session.spec.sha256 ||
      Buffer.byteLength(specText, 'utf8') !== session.spec.sizeBytes
    ) {
      throw new PlanError('source-invalid', 'source interview spec bytes do not match');
    }
  }

  async save(artifact: PlanArtifact, markdown: string): Promise<void> {
    const parsed = parsePlanArtifact(artifact);
    const artifacts = planArtifacts(this.projectRoot, parsed.plan.planId);
    if (parsed.plan.path !== path.normalize(artifacts.markdownPath)) {
      throw new PlanError('state-invalid', 'plan path does not match the project root');
    }
    assertPlanDigest(parsed, markdown);
    await this.verifySourceInterview(parsed);
    await this.ensureDirectory(artifacts.directory);
    try {
      await writeFileAtomic(artifacts.markdownPath, markdown);
    } catch {
      throw new PlanError('io', 'cannot write plan markdown', artifacts.markdownPath);
    }
    try {
      await writeFileAtomic(artifacts.recordPath, `${JSON.stringify(parsed, null, 2)}\n`);
    } catch {
      throw new PlanError('io', 'cannot write plan record', artifacts.recordPath);
    }
  }

  async loadDocument(planId: string): Promise<PlanDocument> {
    const artifacts = planArtifacts(this.projectRoot, planId);
    await this.verifyDirectory(artifacts.directory);
    await this.verifyRegularFile(artifacts.recordPath, 'plan record');
    let recordText: string;
    try {
      recordText = await readFile(artifacts.recordPath, 'utf8');
    } catch {
      throw new PlanError('io', 'cannot read plan record', artifacts.recordPath);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(recordText);
    } catch {
      throw new PlanError('state-invalid', 'plan record is not valid JSON', artifacts.recordPath);
    }
    const artifact = parsePlanArtifact(raw);
    if (artifact.plan.planId !== planId) {
      throw new PlanError('state-invalid', 'stored plan id does not match');
    }
    if (artifact.plan.path !== path.normalize(artifacts.markdownPath)) {
      throw new PlanError('state-invalid', 'plan path does not match the project root');
    }
    await this.verifyRegularFile(artifacts.markdownPath, 'plan markdown');
    let markdown: string;
    try {
      markdown = await readFile(artifacts.markdownPath, 'utf8');
    } catch {
      throw new PlanError('state-invalid', 'plan markdown not found', artifacts.markdownPath);
    }
    assertPlanDigest(artifact, markdown);
    await this.verifySourceInterview(artifact);
    return { artifact, markdown };
  }

  async load(planId: string): Promise<PlanArtifact> {
    return (await this.loadDocument(planId)).artifact;
  }
}
