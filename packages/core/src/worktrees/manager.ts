import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { SCHEMA_VERSION, gitObjectIdSchema } from '../domain/index.js';
import { writeFileAtomic } from '../platform/atomic-write.js';
import { PlatformError } from '../platform/errors.js';
import { assertPathInside, isAbsoluteHostPath, realPathInside } from '../platform/paths.js';
import {
  PortError,
  isPortError,
  type GitPort,
  type GitRepository,
  type GitStatus,
} from '../ports/index.js';
import { systemClock, type Clock } from '../state/index.js';

import { WorktreeError, isWorktreeError, type WorktreeErrorCode } from './errors.js';
import { worktreeArtifacts, type WorktreeArtifacts } from './paths.js';
import {
  worktreeCreateInputSchema,
  worktreeRecordSchema,
  worktreeScopeSchema,
  worktreeIdSchema,
  type WorktreeCreateInput,
  type WorktreeRecord,
  type WorktreeScope,
} from './types.js';

export interface WorktreeManagerOptions {
  readonly git: GitPort;
  /** Must resolve inside the repository root; defaults to `<repository>/.dk/worktrees`. */
  readonly worktreeRoot?: string;
  readonly clock?: Clock;
  readonly newWorktreeId?: () => string;
  readonly platform?: NodeJS.Platform;
  /** Canonicalise the ready checkout on load; tests that model Git without a filesystem disable it. */
  readonly verifyCheckout?: boolean;
}

const MAX_RECORD_BYTES = 65_536;

const errorCode = (cause: unknown): string | undefined => {
  if (!(cause instanceof Error) || !('code' in cause)) return undefined;
  return typeof cause.code === 'string' ? cause.code : undefined;
};

const isMissing = (cause: unknown): boolean => errorCode(cause) === 'ENOENT';
const isExisting = (cause: unknown): boolean => errorCode(cause) === 'EEXIST';

const formatIssues = (issues: readonly { path: PropertyKey[]; message: string }[]): string =>
  issues
    .slice(0, 4)
    .map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.message}`)
    .join(',');

const inputError = (issues: readonly { path: PropertyKey[]; message: string }[]): WorktreeError =>
  new WorktreeError('invalid-input', `worktree input is invalid (${formatIssues(issues)})`);

const slug = (value: string, maxLength: number): string => {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');
  return normalized.length > 0 ? normalized : 'task';
};

const samePath = (left: string, right: string, platform: NodeJS.Platform): boolean => {
  const normalize = (value: string): string => path.normalize(path.resolve(value));
  return platform === 'win32'
    ? normalize(left).toLowerCase() === normalize(right).toLowerCase()
    : normalize(left) === normalize(right);
};

const comparablePath = (value: string, platform: NodeJS.Platform): string => {
  const normalized = value.replaceAll('\\', '/').replace(/^\.\//, '');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
};

const isUnder = (file: string, prefix: string, platform: NodeJS.Platform): boolean => {
  const candidate = comparablePath(file, platform);
  const scope = comparablePath(prefix, platform);
  return candidate === scope || candidate.startsWith(`${scope}/`);
};

const withinScope = (
  file: string,
  writePaths: readonly string[],
  platform: NodeJS.Platform,
): boolean => writePaths.some((allowed) => isUnder(file, allowed, platform));

/**
 * Creates and inspects isolated Git worktrees for writer tasks. It never stashes, resets or
 * checks out the caller's checkout: a dirty base or dirty worktree fails closed unless cleanup
 * is explicitly forced by the owner.
 */
export class WorktreeManager {
  private readonly git: GitPort;
  private readonly configuredRoot: string | undefined;
  private readonly clock: Clock;
  private readonly newWorktreeId: () => string;
  private readonly platform: NodeJS.Platform;
  private readonly verifyCheckout: boolean;
  private readonly projectRoot: string;

  constructor(projectRoot: string, options: WorktreeManagerOptions) {
    if (!isAbsoluteHostPath(projectRoot)) {
      throw new WorktreeError('invalid-input', 'projectRoot must be an absolute path');
    }
    if (options.worktreeRoot !== undefined && !isAbsoluteHostPath(options.worktreeRoot)) {
      throw new WorktreeError('invalid-input', 'worktreeRoot must be an absolute path');
    }
    this.projectRoot = path.normalize(projectRoot);
    this.git = options.git;
    this.configuredRoot =
      options.worktreeRoot === undefined ? undefined : path.normalize(options.worktreeRoot);
    this.clock = options.clock ?? systemClock;
    this.newWorktreeId = options.newWorktreeId ?? ((): string => `w-${randomUUID()}`);
    this.platform = options.platform ?? process.platform;
    this.verifyCheckout = options.verifyCheckout ?? true;
  }

  async create(raw: unknown): Promise<WorktreeRecord> {
    const parsed = worktreeCreateInputSchema.safeParse(raw);
    if (!parsed.success) throw inputError(parsed.error.issues);
    const input = parsed.data;
    const projectRoot = await this.resolveProjectRoot();
    const repository = await this.discover(projectRoot);
    if (repository.bare)
      throw new WorktreeError('invalid-input', 'cannot create a worktree for a bare repository');

    const base = input.base ?? repository.head;
    if (input.base !== undefined && input.base !== repository.head) {
      throw new WorktreeError(
        'base-mismatch',
        'the requested base is not the current HEAD; check out the intended base first',
      );
    }
    const baseStatus = await this.gitStatus(repository.root);
    const ownedPrefix = this.ownedStatePrefix(repository.root);
    const dirty = baseStatus.files.filter(
      (file) => ownedPrefix === undefined || !isUnder(file, ownedPrefix, this.platform),
    );
    if (dirty.length > 0) {
      throw new WorktreeError(
        'dirty-base',
        `the base checkout has ${String(dirty.length)} changed path(s) (${dirty.slice(0, 5).join(', ')}); ask the user to commit or remove them`,
      );
    }

    const root = await this.ensureRoot(repository.root);
    const worktreeId = this.generateId();
    const artifacts = worktreeArtifacts(root, worktreeId);
    await this.ensureRecordDirectory(root, artifacts);

    const branch = input.branch ?? this.generatedBranch(input, worktreeId);
    const createdAt = this.timestamp();
    const creating = worktreeRecordSchema.parse({
      schemaVersion: SCHEMA_VERSION,
      worktreeId,
      runId: input.runId,
      taskId: input.taskId,
      repositoryRoot: repository.root,
      commonDir: repository.commonDir,
      path: artifacts.checkoutPath,
      branch,
      base,
      head: base,
      writePaths: input.writePaths,
      status: 'creating',
      createdAt,
      updatedAt: createdAt,
    });
    await this.writeRecord(artifacts, creating);

    try {
      const worktree = await this.gitCall('create worktree', () =>
        this.git.createWorktree({
          path: artifacts.checkoutPath,
          branch,
          base,
        }),
      );
      if (
        !samePath(worktree.path, artifacts.checkoutPath, this.platform) ||
        worktree.branch !== branch ||
        worktree.base !== base ||
        worktree.head !== base
      ) {
        throw new WorktreeError(
          'base-mismatch',
          'Git returned a worktree that does not match the pinned base, branch or path',
        );
      }
      const ready = worktreeRecordSchema.parse({
        ...creating,
        head: worktree.head,
        status: 'ready',
        updatedAt: this.timestamp(createdAt),
      });
      await this.replaceRecord(artifacts, ready);
      return ready;
    } catch (cause) {
      const failure = this.classify(cause);
      await this.markFailed(artifacts, creating, failure.code).catch(() => undefined);
      throw failure;
    }
  }

  async load(worktreeId: string): Promise<WorktreeRecord> {
    const projectRoot = await this.resolveProjectRoot();
    const repository = await this.discover(projectRoot);
    const root = await this.ensureRoot(repository.root, false);
    const artifacts = worktreeArtifacts(root, worktreeId);
    await this.ensureDirectoryChain(root, artifacts.directory, false);
    const record = await this.readRecord(artifacts);
    if (record.worktreeId !== worktreeId) {
      throw new WorktreeError('state-invalid', 'worktree record id does not match its directory');
    }
    if (!samePath(record.path, artifacts.checkoutPath, this.platform)) {
      throw new WorktreeError('state-invalid', 'worktree record path is not the controlled path');
    }
    if (
      !samePath(record.repositoryRoot, repository.root, this.platform) ||
      !samePath(record.commonDir, repository.commonDir, this.platform)
    ) {
      throw new WorktreeError('state-invalid', 'worktree record belongs to another repository');
    }
    if (record.status !== 'ready') {
      throw new WorktreeError(
        'worktree-missing',
        `worktree is ${record.status}; recreate it instead of reusing stale ownership`,
      );
    }
    if (this.verifyCheckout) {
      try {
        const info = await lstat(artifacts.checkoutPath);
        if (info.isSymbolicLink() || !info.isDirectory()) {
          throw new WorktreeError('path-escape', 'worktree checkout is not a controlled directory');
        }
        await realPathInside(root, artifacts.checkoutPath);
      } catch (cause) {
        if (cause instanceof WorktreeError) throw cause;
        if (isMissing(cause)) {
          throw new WorktreeError('worktree-missing', 'worktree checkout does not exist', cause);
        }
        throw this.platformFailure(cause);
      }
    }
    return record;
  }

  async verifyScope(worktreeId: string, result?: string): Promise<WorktreeScope> {
    const record = await this.load(worktreeId);
    const status = await this.gitStatus(record.path);
    const parsedResult =
      result === undefined
        ? undefined
        : (() => {
            const parsed = gitObjectIdSchema.safeParse(result);
            if (!parsed.success) {
              throw new WorktreeError(
                'invalid-input',
                'result commit must be a full Git object id',
              );
            }
            return parsed.data;
          })();
    if (parsedResult !== undefined && parsedResult !== status.head) {
      throw new WorktreeError(
        'stale-result',
        'the reported result is not the current worktree HEAD; verify after the final commit',
      );
    }

    let committed: readonly string[] = [];
    if (status.head !== record.base) {
      const diff = await this.gitCall('diff worktree', () =>
        this.git.diff({ worktree: record.path, base: record.base, result: status.head }),
      );
      if (diff.base !== record.base || diff.result !== status.head) {
        throw new WorktreeError('io', 'Git diff does not match the worktree base or head');
      }
      committed = diff.files;
    }
    const files = [...new Set([...committed, ...status.files])];
    const head = status.head;
    const clean = files.length === 0;

    const allowed = [...new Set(files.map((file) => file.replaceAll('\\', '/')))].sort();
    const violations = allowed.filter(
      (file) => !withinScope(file, record.writePaths, this.platform),
    );
    if (violations.length > 0) {
      const sample = violations.slice(0, 5).join(', ');
      throw new WorktreeError(
        'scope-violation',
        `${String(violations.length)} changed path(s) are outside the task scope: ${sample}`,
      );
    }
    return worktreeScopeSchema.parse({
      worktreeId,
      base: record.base,
      head,
      clean,
      files: allowed,
    });
  }

  async remove(worktreeId: string, force = false): Promise<WorktreeRecord> {
    const record = await this.load(worktreeId);
    const status = await this.gitStatus(record.path);
    if (!status.clean && !force) {
      throw new WorktreeError(
        'dirty-worktree',
        `worktree has ${String(status.files.length)} uncommitted path(s); refusing non-forced cleanup`,
      );
    }
    await this.gitCall('remove worktree', () => this.git.removeWorktree(record.path, force));
    const root = await this.ensureRoot(record.repositoryRoot, false);
    const artifacts = worktreeArtifacts(root, worktreeId);
    const removedAt = this.timestamp(record.updatedAt);
    const removed = worktreeRecordSchema.parse({
      ...record,
      status: 'removed',
      updatedAt: removedAt,
      removedAt,
    });
    await this.replaceRecord(artifacts, removed);
    return removed;
  }

  private generatedBranch(input: WorktreeCreateInput, worktreeId: string): string {
    const suffix = worktreeId.slice(2, 10);
    return `dk/${slug(input.taskId, 24)}-${suffix}`;
  }

  private generateId(): string {
    const parsed = worktreeIdSchema.safeParse(this.newWorktreeId());
    if (!parsed.success)
      throw new WorktreeError('invalid-input', 'generated worktree id is not valid');
    return parsed.data;
  }

  private timestamp(after?: string): string {
    let iso: string;
    try {
      iso = this.clock.now().toISOString();
    } catch (cause) {
      throw new WorktreeError('invalid-input', 'clock did not return a valid date', cause);
    }
    return after !== undefined && Date.parse(iso) < Date.parse(after) ? after : iso;
  }

  private async resolveProjectRoot(): Promise<string> {
    try {
      const info = await lstat(this.projectRoot);
      if (!info.isDirectory()) {
        throw new WorktreeError('invalid-input', 'projectRoot is not a directory');
      }
      return await realpath(this.projectRoot);
    } catch (cause) {
      if (cause instanceof WorktreeError) throw cause;
      if (isMissing(cause)) {
        throw new WorktreeError('invalid-input', 'projectRoot does not exist', cause);
      }
      throw new WorktreeError('io', 'cannot inspect projectRoot', cause);
    }
  }

  private async discover(projectRoot: string): Promise<GitRepository> {
    return this.gitCall('discover repository', () => this.git.discover(projectRoot));
  }

  private async gitStatus(target: string): Promise<GitStatus> {
    const status = await this.gitCall('status checkout', () => this.git.status(target));
    if (!samePath(status.path, target, this.platform)) {
      throw new WorktreeError('io', 'Git status returned a different checkout');
    }
    return status;
  }

  private ownedStatePrefix(repositoryRoot: string): string | undefined {
    const requested =
      this.configuredRoot === undefined
        ? path.join(repositoryRoot, '.dk', 'worktrees')
        : this.configuredRoot;
    const relative = path.relative(repositoryRoot, requested).replaceAll('\\', '/');
    if (relative.length === 0 || relative === '..' || relative.startsWith('../')) return undefined;
    const first = relative.split('/')[0];
    return first === '.dk' ? '.dk' : relative;
  }

  private async ensureRoot(repositoryRoot: string, create = true): Promise<string> {
    const requested =
      this.configuredRoot === undefined
        ? path.join(repositoryRoot, '.dk', 'worktrees')
        : this.configuredRoot;
    try {
      assertPathInside(repositoryRoot, requested);
    } catch (cause) {
      throw new WorktreeError('path-escape', 'worktreeRoot escapes the repository root', cause);
    }
    await this.ensureDirectoryChain(repositoryRoot, requested, create);
    if (!create) {
      try {
        return await realPathInside(repositoryRoot, requested);
      } catch (cause) {
        if (cause instanceof PlatformError && cause.code === 'realpath-failed') {
          throw new WorktreeError('worktree-missing', 'worktree root does not exist', cause);
        }
        throw this.platformFailure(cause);
      }
    }
    try {
      return await realPathInside(repositoryRoot, requested);
    } catch (cause) {
      throw this.platformFailure(cause);
    }
  }

  private async ensureDirectoryChain(
    repositoryRoot: string,
    target: string,
    create: boolean,
  ): Promise<void> {
    const relative = path.relative(repositoryRoot, target);
    if (relative === '') return;
    let current = repositoryRoot;
    for (const segment of relative.split(path.sep)) {
      current = path.join(current, segment);
      try {
        const info = await lstat(current);
        if (info.isSymbolicLink()) {
          throw new WorktreeError('path-escape', 'worktree root traverses a symlink or junction');
        }
        if (!info.isDirectory()) {
          throw new WorktreeError('path-escape', 'worktree root component is not a directory');
        }
      } catch (cause) {
        if (cause instanceof WorktreeError) throw cause;
        if (!isMissing(cause)) throw new WorktreeError('io', 'cannot inspect worktree root', cause);
        if (!create)
          throw new WorktreeError('worktree-missing', 'worktree root does not exist', cause);
        try {
          await mkdir(current);
        } catch (mkdirCause) {
          if (!isExisting(mkdirCause)) {
            throw new WorktreeError('io', 'cannot create worktree root', mkdirCause);
          }
          const info = await lstat(current);
          if (info.isSymbolicLink() || !info.isDirectory()) {
            throw new WorktreeError('path-escape', 'worktree root traverses a symlink or junction');
          }
        }
      }
    }
  }

  private async ensureRecordDirectory(root: string, artifacts: WorktreeArtifacts): Promise<void> {
    try {
      const info = await lstat(artifacts.directory);
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new WorktreeError(
          'path-escape',
          'worktree record path is not a controlled directory',
        );
      }
      throw new WorktreeError('worktree-exists', 'worktree directory already exists');
    } catch (cause) {
      if (cause instanceof WorktreeError) throw cause;
      if (!isMissing(cause))
        throw new WorktreeError('io', 'cannot inspect worktree directory', cause);
    }
    try {
      await mkdir(artifacts.directory);
    } catch (cause) {
      if (isExisting(cause)) throw new WorktreeError('worktree-exists', 'worktree already exists');
      throw new WorktreeError('io', 'cannot create worktree directory', cause);
    }
    try {
      await realPathInside(root, artifacts.directory);
    } catch (cause) {
      throw this.platformFailure(cause);
    }
  }

  private async writeRecord(artifacts: WorktreeArtifacts, record: WorktreeRecord): Promise<void> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(artifacts.recordPath, 'wx', 0o600);
      await handle.writeFile(this.serialize(record), 'utf8');
      await handle.sync();
    } catch (cause) {
      if (isExisting(cause))
        throw new WorktreeError('worktree-exists', 'worktree record already exists');
      throw new WorktreeError('io', 'cannot write worktree record', cause);
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private async replaceRecord(artifacts: WorktreeArtifacts, record: WorktreeRecord): Promise<void> {
    try {
      await writeFileAtomic(artifacts.recordPath, this.serialize(record));
    } catch (cause) {
      throw new WorktreeError('io', 'cannot update worktree record', cause);
    }
  }

  private async readRecord(artifacts: WorktreeArtifacts): Promise<WorktreeRecord> {
    try {
      const info = await lstat(artifacts.recordPath);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new WorktreeError('state-invalid', 'worktree record is not a regular file');
      }
      if (info.size > MAX_RECORD_BYTES) {
        throw new WorktreeError('state-invalid', 'worktree record is too large');
      }
      const raw = await readFile(artifacts.recordPath, 'utf8');
      const parsed = worktreeRecordSchema.safeParse(JSON.parse(raw) as unknown);
      if (!parsed.success) {
        throw new WorktreeError(
          'state-invalid',
          `worktree record is invalid (${formatIssues(parsed.error.issues)})`,
        );
      }
      return parsed.data;
    } catch (cause) {
      if (cause instanceof WorktreeError) throw cause;
      if (isMissing(cause))
        throw new WorktreeError('worktree-missing', 'worktree record does not exist', cause);
      if (cause instanceof SyntaxError) {
        throw new WorktreeError('state-invalid', 'worktree record is not valid JSON', cause);
      }
      throw new WorktreeError('io', 'cannot read worktree record', cause);
    }
  }

  private async markFailed(
    artifacts: WorktreeArtifacts,
    record: WorktreeRecord,
    failureCode: WorktreeErrorCode,
  ): Promise<void> {
    const failed = worktreeRecordSchema.parse({
      ...record,
      status: 'failed',
      failureCode,
      updatedAt: this.timestamp(record.updatedAt),
    });
    await this.replaceRecord(artifacts, failed);
  }

  private serialize(record: WorktreeRecord): string {
    return `${JSON.stringify(record, null, 2)}\n`;
  }

  private async gitCall<T>(label: string, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (cause) {
      if (isWorktreeError(cause)) throw cause;
      if (isPortError(cause)) {
        const mapped: WorktreeErrorCode =
          cause.code === 'git-conflict'
            ? 'git-conflict'
            : cause.code === 'invalid-input'
              ? 'invalid-input'
              : 'io';
        throw new WorktreeError(mapped, `Git ${label} failed`, cause);
      }
      throw new WorktreeError('io', `Git ${label} failed`, cause);
    }
  }

  private classify(cause: unknown): WorktreeError {
    if (isWorktreeError(cause)) return cause;
    if (isPortError(cause) || cause instanceof PlatformError) {
      const code: WorktreeErrorCode =
        cause instanceof PortError && cause.code === 'git-conflict'
          ? 'git-conflict'
          : cause instanceof PortError && cause.code === 'invalid-input'
            ? 'invalid-input'
            : 'io';
      return new WorktreeError(code, 'worktree creation failed', cause);
    }
    return new WorktreeError('io', 'worktree creation failed', cause);
  }

  private platformFailure(cause: unknown): WorktreeError {
    if (isWorktreeError(cause)) return cause;
    if (cause instanceof PlatformError) {
      const code: WorktreeErrorCode =
        cause.code === 'path-escape' || cause.code === 'symlink-escape' ? 'path-escape' : 'io';
      return new WorktreeError(code, 'worktree path check failed', cause);
    }
    return new WorktreeError('io', 'worktree path check failed', cause);
  }
}
