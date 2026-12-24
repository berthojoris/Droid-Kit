import { lstat, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { writeFileAtomic } from '../platform/atomic-write.js';
import { assertPathInside, isAbsoluteHostPath, realPathInside } from '../platform/paths.js';

import { assertAnalysisMarkdown, parseAnalysisArtifact } from './engine.js';
import { AnalysisError } from './errors.js';
import { analysisArtifacts } from './paths.js';
import { ANALYSIS_MAX_SOURCE_BYTES, type AnalysisArtifact } from './types.js';

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
};

const normalizeLines = (value: string): string =>
  value.replaceAll('\r\n', '\n').replaceAll('\r', '\n');

/**
 * Analysis reports live under `.omd/analysis/<analysisId>/`. Saving and loading verify every
 * cited path and line against the real repository, but the store never writes a source file.
 */
export class NodeAnalysisStore {
  readonly projectRoot: string;

  constructor(projectRoot: string) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new AnalysisError('invalid-input', 'projectRoot must be an absolute path');
    }
    this.projectRoot = path.normalize(projectRoot);
  }

  private async verifyProjectRoot(): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(this.projectRoot);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new AnalysisError('state-invalid', 'project root not found', this.projectRoot);
      }
      throw new AnalysisError('io', 'cannot inspect project root', this.projectRoot);
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new AnalysisError(
        'state-invalid',
        'project root is not a real directory',
        this.projectRoot,
      );
    }
  }

  private async verifyDirectory(directory: string, label: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(directory);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new AnalysisError('state-invalid', `${label} not found`, directory);
      }
      throw new AnalysisError('io', `cannot inspect ${label}`, directory);
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new AnalysisError('state-invalid', `${label} is not a real directory`, directory);
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new AnalysisError(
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
      throw new AnalysisError('state-invalid', 'analysis directory escapes the project root');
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
          throw new AnalysisError('io', 'cannot inspect analysis directory', current);
        }
        try {
          await mkdir(current);
        } catch {
          throw new AnalysisError('io', 'cannot create analysis directory', current);
        }
        try {
          stats = await lstat(current);
        } catch {
          throw new AnalysisError('io', 'cannot inspect analysis directory', current);
        }
      }
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        throw new AnalysisError(
          'state-invalid',
          'analysis directory is not a real directory',
          current,
        );
      }
      try {
        await realPathInside(this.projectRoot, current);
      } catch {
        throw new AnalysisError(
          'state-invalid',
          'analysis directory escapes the project root',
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
        throw new AnalysisError('state-invalid', `${label} not found`, target);
      }
      throw new AnalysisError('io', `cannot inspect ${label}`, target);
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new AnalysisError('state-invalid', `${label} is not a regular file`, target);
    }
    try {
      return await readFile(target, 'utf8');
    } catch {
      throw new AnalysisError('io', `cannot read ${label}`, target);
    }
  }

  private async assertAbsent(target: string): Promise<void> {
    try {
      const stats = await lstat(target);
      if (stats.isSymbolicLink() || stats.isFile() || stats.isDirectory()) {
        throw new AnalysisError('record-exists', 'analysis record already exists', target);
      }
      throw new AnalysisError('state-invalid', 'analysis path has an unsupported type', target);
    } catch (error) {
      if (error instanceof AnalysisError) throw error;
      if (errorCode(error) === 'ENOENT') return;
      throw new AnalysisError('io', 'cannot inspect analysis record', target);
    }
  }

  private async verifyEvidence(artifact: AnalysisArtifact): Promise<void> {
    for (const evidence of artifact.evidence) {
      const target = path.resolve(this.projectRoot, evidence.path);
      assertPathInside(this.projectRoot, target);
      let stats: Awaited<ReturnType<typeof lstat>>;
      try {
        stats = await lstat(target);
      } catch (error) {
        if (errorCode(error) === 'ENOENT') {
          throw new AnalysisError(
            'state-invalid',
            'analysis evidence file not found',
            evidence.path,
          );
        }
        throw new AnalysisError('io', 'cannot inspect analysis evidence file', evidence.path);
      }
      if (stats.isSymbolicLink() || !stats.isFile()) {
        throw new AnalysisError(
          'state-invalid',
          'analysis evidence is not a regular source file',
          evidence.path,
        );
      }
      if (stats.size > ANALYSIS_MAX_SOURCE_BYTES) {
        throw new AnalysisError(
          'state-invalid',
          'analysis source file is too large',
          evidence.path,
        );
      }
      let realTarget: string;
      try {
        realTarget = await realPathInside(this.projectRoot, target);
      } catch {
        throw new AnalysisError(
          'state-invalid',
          'analysis evidence resolves outside the project root',
          evidence.path,
        );
      }
      let text: string;
      try {
        text = await readFile(realTarget, 'utf8');
      } catch {
        throw new AnalysisError('io', 'cannot read analysis evidence file', evidence.path);
      }
      const lines = normalizeLines(text).split('\n');
      if (evidence.endLine > lines.length) {
        throw new AnalysisError(
          'state-invalid',
          'analysis evidence line range is outside the file',
          evidence.path,
        );
      }
      const excerpt = lines.slice(evidence.startLine - 1, evidence.endLine).join('\n');
      if (normalizeLines(evidence.excerpt) !== excerpt) {
        throw new AnalysisError(
          'state-invalid',
          'analysis evidence excerpt does not match the source lines',
          evidence.path,
        );
      }
    }
  }

  async save(rawArtifact: unknown, markdown: string): Promise<AnalysisArtifact> {
    const artifact = parseAnalysisArtifact(rawArtifact);
    assertAnalysisMarkdown(artifact, markdown);
    await this.verifyProjectRoot();
    await this.verifyEvidence(artifact);
    const artifacts = analysisArtifacts(this.projectRoot, artifact.analysisId);
    await this.assertAbsent(artifacts.recordPath);
    await this.assertAbsent(artifacts.markdownPath);
    try {
      await this.ensureDirectory(artifacts.directory);
      await writeFileAtomic(artifacts.markdownPath, markdown);
      await writeFileAtomic(artifacts.recordPath, `${JSON.stringify(artifact, null, 2)}\n`);
    } catch (error) {
      if (error instanceof AnalysisError) throw error;
      throw new AnalysisError('io', 'cannot persist analysis report');
    }
    return artifact;
  }

  async load(analysisId: string): Promise<AnalysisArtifact> {
    const artifacts = analysisArtifacts(this.projectRoot, analysisId);
    await this.verifyDirectory(artifacts.directory, 'analysis directory');
    const markdown = await this.readRegularFile(artifacts.markdownPath, 'analysis report');
    const recordText = await this.readRegularFile(artifacts.recordPath, 'analysis record');
    let raw: unknown;
    try {
      raw = JSON.parse(recordText);
    } catch {
      throw new AnalysisError('state-invalid', 'analysis record is not JSON', artifacts.recordPath);
    }
    const artifact = parseAnalysisArtifact(raw);
    if (artifact.analysisId !== analysisId) {
      throw new AnalysisError('state-invalid', 'analysis id does not match its path');
    }
    assertAnalysisMarkdown(artifact, markdown);
    await this.verifyEvidence(artifact);
    return artifact;
  }
}
