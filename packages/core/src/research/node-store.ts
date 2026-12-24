import { lstat, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { writeFileAtomic } from '../platform/atomic-write.js';
import { isAbsoluteHostPath, realPathInside } from '../platform/paths.js';

import { assertResearchMarkdown, parseResearchArtifact } from './engine.js';
import { ResearchError } from './errors.js';
import { researchArtifacts } from './paths.js';
import type { ResearchArtifact } from './types.js';

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
};

/**
 * One immutable research record and its rendered Markdown live under
 * `.omd/research/<researchId>/`. The store never edits user source and never overwrites a
 * completed research id.
 */
export class NodeResearchStore {
  readonly projectRoot: string;

  constructor(projectRoot: string) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new ResearchError('invalid-input', 'projectRoot must be an absolute path');
    }
    this.projectRoot = path.normalize(projectRoot);
  }

  private async verifyProjectRoot(): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(this.projectRoot);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new ResearchError('state-invalid', 'project root not found', this.projectRoot);
      }
      throw new ResearchError('io', 'cannot inspect project root', this.projectRoot);
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new ResearchError(
        'state-invalid',
        'project root is not a real directory',
        this.projectRoot,
      );
    }
    try {
      await realPathInside(this.projectRoot, this.projectRoot);
    } catch {
      throw new ResearchError('state-invalid', 'project root resolves outside itself');
    }
  }

  private async verifyDirectory(directory: string, label: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(directory);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new ResearchError('state-invalid', `${label} not found`, directory);
      }
      throw new ResearchError('io', `cannot inspect ${label}`, directory);
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new ResearchError('state-invalid', `${label} is not a real directory`, directory);
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new ResearchError(
        'state-invalid',
        `${label} resolves outside the project root`,
        directory,
      );
    }
  }

  private async ensureDirectory(directory: string): Promise<void> {
    await this.verifyProjectRoot();
    const relative = path.relative(this.projectRoot, directory);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new ResearchError('state-invalid', 'research directory escapes the project root');
    }
    let current = this.projectRoot;
    const segments = relative === '' ? [] : relative.split(path.sep);
    for (const segment of segments) {
      current = path.join(current, segment);
      let stats: Awaited<ReturnType<typeof lstat>>;
      try {
        stats = await lstat(current);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          throw new ResearchError('io', 'cannot inspect research directory', current);
        }
        try {
          await mkdir(current);
        } catch {
          throw new ResearchError('io', 'cannot create research directory', current);
        }
        try {
          stats = await lstat(current);
        } catch {
          throw new ResearchError('io', 'cannot inspect research directory', current);
        }
      }
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        throw new ResearchError(
          'state-invalid',
          'research directory is not a real directory',
          current,
        );
      }
      try {
        await realPathInside(this.projectRoot, current);
      } catch {
        throw new ResearchError(
          'state-invalid',
          'research directory escapes the project root',
          current,
        );
      }
    }
  }

  private async readRegularFile(target: string, label: string): Promise<string> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(target);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new ResearchError('state-invalid', `${label} not found`, target);
      }
      throw new ResearchError('io', `cannot inspect ${label}`, target);
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new ResearchError('state-invalid', `${label} is not a regular file`, target);
    }
    try {
      return await readFile(target, 'utf8');
    } catch {
      throw new ResearchError('io', `cannot read ${label}`, target);
    }
  }

  private async assertAbsent(target: string): Promise<void> {
    try {
      const stats = await lstat(target);
      if (stats.isSymbolicLink() || stats.isFile() || stats.isDirectory()) {
        throw new ResearchError('record-exists', 'research record already exists', target);
      }
      throw new ResearchError('state-invalid', 'research path has an unsupported type', target);
    } catch (error) {
      if (error instanceof ResearchError) throw error;
      if (errorCode(error) === 'ENOENT') return;
      throw new ResearchError('io', 'cannot inspect research record', target);
    }
  }

  async save(rawArtifact: unknown, markdown: string): Promise<ResearchArtifact> {
    const artifact = parseResearchArtifact(rawArtifact);
    assertResearchMarkdown(artifact, markdown);
    const artifacts = researchArtifacts(this.projectRoot, artifact.researchId);
    await this.verifyProjectRoot();
    await this.assertAbsent(artifacts.recordPath);
    await this.assertAbsent(artifacts.markdownPath);
    try {
      await this.ensureDirectory(artifacts.directory);
      await writeFileAtomic(artifacts.markdownPath, markdown);
      await writeFileAtomic(artifacts.recordPath, `${JSON.stringify(artifact, null, 2)}\n`);
    } catch (error) {
      if (error instanceof ResearchError) throw error;
      throw new ResearchError('io', 'cannot persist research record');
    }
    return artifact;
  }

  async load(researchId: string): Promise<ResearchArtifact> {
    const artifacts = researchArtifacts(this.projectRoot, researchId);
    await this.verifyDirectory(artifacts.directory, 'research directory');
    const markdown = await this.readRegularFile(artifacts.markdownPath, 'research Markdown');
    const recordText = await this.readRegularFile(artifacts.recordPath, 'research record');
    let raw: unknown;
    try {
      raw = JSON.parse(recordText);
    } catch {
      throw new ResearchError('state-invalid', 'research record is not JSON', artifacts.recordPath);
    }
    const artifact = parseResearchArtifact(raw);
    if (artifact.researchId !== researchId) {
      throw new ResearchError('state-invalid', 'research id does not match its path');
    }
    assertResearchMarkdown(artifact, markdown);
    return artifact;
  }
}
