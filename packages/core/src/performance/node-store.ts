import { lstat, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { Artifact } from '../domain/index.js';
import { canonicalJson, sha256Hex } from '../state/index.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { assertPathInside, isAbsoluteHostPath, realPathInside } from '../platform/paths.js';

import { PerformanceError } from './errors.js';
import {
  performanceBaselinePayloadSchema,
  performanceResultPayloadSchema,
  type PerformanceBaselinePayload,
  type PerformanceResultPayload,
  type PerformanceStorePort,
} from './types.js';

const errorCode = (error: unknown): string | undefined => {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
};

/**
 * Writes performance evidence under `.omd/performance/<runId>/`. Baseline and result records
 * are canonical JSON with no trailing newline so the engine can verify the artifact digest
 * against the exact bytes the store wrote.
 */
export class NodePerformanceStore implements PerformanceStorePort {
  readonly projectRoot: string;

  constructor(projectRoot: string) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new PerformanceError('invalid-input', 'projectRoot must be an absolute path');
    }
    this.projectRoot = path.normalize(projectRoot);
  }

  async writeBaseline(record: PerformanceBaselinePayload, signal?: AbortSignal): Promise<Artifact> {
    signal?.throwIfAborted();
    const parsed = performanceBaselinePayloadSchema.safeParse(record);
    if (!parsed.success) {
      throw new PerformanceError('invalid-input', 'baseline artifact record is invalid');
    }
    return this.write(parsed.data.runId, 'baseline', parsed.data, signal);
  }

  async writeResult(record: PerformanceResultPayload, signal?: AbortSignal): Promise<Artifact> {
    signal?.throwIfAborted();
    const parsed = performanceResultPayloadSchema.safeParse(record);
    if (!parsed.success) {
      throw new PerformanceError('invalid-input', 'result artifact record is invalid');
    }
    return this.write(parsed.data.runId, 'result', parsed.data, signal);
  }

  private async verifyProjectRoot(): Promise<void> {
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(this.projectRoot);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') {
        throw new PerformanceError('artifact-failed', 'project root not found');
      }
      throw new PerformanceError('artifact-failed', 'cannot inspect project root');
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new PerformanceError('artifact-failed', 'project root is not a real directory');
    }
    try {
      await realPathInside(this.projectRoot, this.projectRoot);
    } catch {
      throw new PerformanceError('artifact-failed', 'project root resolves outside itself');
    }
  }

  private async ensureDirectory(relative: string): Promise<string> {
    await this.verifyProjectRoot();
    const target = path.join(this.projectRoot, relative);
    assertPathInside(this.projectRoot, target);
    let current = this.projectRoot;
    for (const segment of relative.split(/[\\/]/)) {
      if (segment.length === 0) continue;
      current = path.join(current, segment);
      let stats: Awaited<ReturnType<typeof lstat>>;
      try {
        stats = await lstat(current);
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') {
          throw new PerformanceError('artifact-failed', 'cannot inspect performance directory');
        }
        try {
          await mkdir(current);
        } catch (error) {
          // A concurrent writer can create the same directory between lstat and mkdir.
          if (errorCode(error) !== 'EEXIST') {
            throw new PerformanceError('artifact-failed', 'cannot create performance directory');
          }
        }
        try {
          stats = await lstat(current);
        } catch {
          throw new PerformanceError('artifact-failed', 'cannot inspect performance directory');
        }
      }
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        throw new PerformanceError('artifact-failed', 'performance path is not a real directory');
      }
      try {
        await realPathInside(this.projectRoot, current);
      } catch {
        throw new PerformanceError('artifact-failed', 'performance path escapes the project root');
      }
    }
    return target;
  }

  private async write(
    runId: string,
    kind: 'baseline' | 'result',
    record: PerformanceBaselinePayload | PerformanceResultPayload,
    signal?: AbortSignal,
  ): Promise<Artifact> {
    signal?.throwIfAborted();
    const content = canonicalJson(record);
    const directory = await this.ensureDirectory(path.join('.omd', 'performance', runId));
    // The content digest makes repeated evaluations in one run distinct while keeping an
    // identical retry idempotent; fixed baseline.json/result.json names would overwrite history.
    const target = path.join(directory, `${kind}-${sha256Hex(content)}.json`);
    assertPathInside(this.projectRoot, target);
    signal?.throwIfAborted();
    try {
      await writeFileAtomic(target, content, signal === undefined ? {} : { signal });
    } catch (cause) {
      // A concurrent writer may have won the same content-addressed target. If its bytes are
      // already the record we were asked to write, the write is idempotently complete.
      let existing: string;
      try {
        existing = await readFile(target, 'utf8');
      } catch {
        throw cause;
      }
      if (existing !== content) throw cause;
    }
    let written: string;
    try {
      written = await readFile(target, 'utf8');
    } catch {
      throw new PerformanceError('artifact-failed', 'cannot read the performance artifact back');
    }
    if (written !== content) {
      throw new PerformanceError('artifact-failed', 'performance artifact was not written exactly');
    }
    return {
      path: target,
      sha256: sha256Hex(content),
      sizeBytes: Buffer.byteLength(content, 'utf8'),
    };
  }
}
