import { lstat, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { assertPathInside, isAbsoluteHostPath, realPathInside } from '../platform/paths.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { sha256Hex } from '../state/canonical.js';

import { assertInterviewParent, parseInterviewSession, type FinalizedInterview } from './engine.js';
import { InterviewError } from './errors.js';
import { interviewArtifacts } from './paths.js';
import type { InterviewSession } from './types.js';

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
};

export interface InterviewStore {
  save(session: InterviewSession): Promise<void>;
  load(interviewId: string, parentSessionId: string): Promise<InterviewSession>;
  writeSpec(session: InterviewSession, markdown: string): Promise<void>;
}

/**
 * Persists interview state and the rendered spec under the project's `.omd/interviews` directory.
 * Spec bytes are verified against the session digest before writing, and finalization writes the
 * spec before the session so a crash cannot leave a complete state without its artifact.
 */
export class NodeInterviewStore implements InterviewStore {
  readonly projectRoot: string;

  constructor(projectRoot: string) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new InterviewError('invalid-input', 'projectRoot must be an absolute path');
    }
    this.projectRoot = path.normalize(projectRoot);
  }

  private assertRoot(session: InterviewSession): void {
    if (session.projectRoot !== this.projectRoot) {
      throw new InterviewError('state-invalid', 'interview belongs to a different project root');
    }
  }

  private async verifyDirectory(directory: string): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(directory);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new InterviewError('state-invalid', 'interview directory not found', directory);
      }
      throw new InterviewError('io', 'cannot inspect interview directory', directory);
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new InterviewError(
        'state-invalid',
        'interview path is not a real directory',
        directory,
      );
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new InterviewError(
        'state-invalid',
        'interview directory resolves outside the project root',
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
        throw new InterviewError('io', 'cannot inspect interview directory', directory);
      }
      try {
        await mkdir(directory);
      } catch {
        throw new InterviewError('io', 'cannot create interview directory', directory);
      }
      try {
        stats = await lstat(directory);
      } catch {
        throw new InterviewError('io', 'cannot inspect interview directory', directory);
      }
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new InterviewError(
        'state-invalid',
        'interview path is not a real directory',
        directory,
      );
    }
    try {
      await realPathInside(this.projectRoot, directory);
    } catch {
      throw new InterviewError(
        'state-invalid',
        'interview directory resolves outside the project root',
        directory,
      );
    }
  }

  private async ensureDirectory(directory: string): Promise<void> {
    assertPathInside(this.projectRoot, directory);
    const relative = path.relative(this.projectRoot, directory);
    let current = this.projectRoot;
    for (const segment of relative.split(/[\\/]/).filter((part) => part.length > 0)) {
      current = path.join(current, segment);
      await this.ensureOneDirectory(current);
    }
  }

  async save(session: InterviewSession): Promise<void> {
    this.assertRoot(session);
    const parsed = parseInterviewSession(session);
    const artifacts = interviewArtifacts(this.projectRoot, parsed.interviewId);
    await this.ensureDirectory(artifacts.directory);
    if (parsed.status === 'complete' && parsed.spec !== undefined) {
      let specText: string;
      try {
        specText = await readFile(artifacts.specPath, 'utf8');
      } catch {
        throw new InterviewError(
          'state-invalid',
          'complete interview requires a written spec before state',
          artifacts.specPath,
        );
      }
      if (
        parsed.spec.sha256 !== sha256Hex(specText) ||
        parsed.spec.sizeBytes !== Buffer.byteLength(specText, 'utf8')
      ) {
        throw new InterviewError(
          'state-invalid',
          'written spec does not match the recorded digest',
        );
      }
    }
    try {
      await writeFileAtomic(artifacts.sessionPath, `${JSON.stringify(parsed, null, 2)}\n`);
    } catch {
      throw new InterviewError('io', 'cannot write interview state', artifacts.sessionPath);
    }
  }

  async load(interviewId: string, parentSessionId: string): Promise<InterviewSession> {
    const artifacts = interviewArtifacts(this.projectRoot, interviewId);
    await this.verifyDirectory(artifacts.directory);
    try {
      const stats = await lstat(artifacts.sessionPath);
      if (stats.isSymbolicLink() || !stats.isFile()) {
        throw new InterviewError(
          'state-invalid',
          'interview state is not a regular file',
          artifacts.sessionPath,
        );
      }
    } catch (error) {
      if (error instanceof InterviewError) throw error;
      if (errorCode(error) === 'ENOENT') {
        throw new InterviewError(
          'state-invalid',
          'interview state not found',
          artifacts.sessionPath,
        );
      }
      throw new InterviewError('io', 'cannot inspect interview state', artifacts.sessionPath);
    }
    let text: string;
    try {
      text = await readFile(artifacts.sessionPath, 'utf8');
    } catch {
      throw new InterviewError('io', 'cannot read interview state', artifacts.sessionPath);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new InterviewError(
        'state-invalid',
        'interview state is not valid JSON',
        artifacts.sessionPath,
      );
    }
    const session = parseInterviewSession(raw);
    this.assertRoot(session);
    if (session.interviewId !== interviewId) {
      throw new InterviewError('state-invalid', 'stored interview id does not match');
    }
    assertInterviewParent(session, parentSessionId);
    return session;
  }

  async writeSpec(session: InterviewSession, markdown: string): Promise<void> {
    this.assertRoot(session);
    const parsed = parseInterviewSession(session);
    if (parsed.status !== 'complete' || parsed.spec === undefined) {
      throw new InterviewError(
        'state-invalid',
        'spec can only be written for a complete interview',
      );
    }
    const artifacts = interviewArtifacts(this.projectRoot, parsed.interviewId);
    if (parsed.spec.path !== artifacts.specPath) {
      throw new InterviewError('state-invalid', 'spec path does not match the project root');
    }
    if (
      parsed.spec.sha256 !== sha256Hex(markdown) ||
      parsed.spec.sizeBytes !== Buffer.byteLength(markdown, 'utf8')
    ) {
      throw new InterviewError('state-invalid', 'spec bytes do not match the recorded digest');
    }
    await this.ensureDirectory(artifacts.directory);
    try {
      await writeFileAtomic(artifacts.specPath, markdown);
    } catch {
      throw new InterviewError('io', 'cannot write interview spec', artifacts.specPath);
    }
  }

  /** Spec first, then the complete session state; both writes are idempotent on retry. */
  async saveFinalized(finalized: FinalizedInterview): Promise<void> {
    await this.writeSpec(finalized.session, finalized.markdown);
    await this.save(finalized.session);
  }
}
