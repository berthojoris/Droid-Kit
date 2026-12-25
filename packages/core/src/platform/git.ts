import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';

import { ZodError } from 'zod';

import { absolutePathSchema, gitObjectIdSchema } from '../domain/index.js';
import { PortError } from '../ports/errors.js';
import {
  cherryPickRequestSchema,
  commitRequestSchema,
  diffRequestSchema,
  gitCommitSchema,
  gitDiffSchema,
  gitRepositorySchema,
  gitStatusSchema,
  gitWorktreeSchema,
  resetRequestSchema,
  worktreeRequestSchema,
  type CherryPickRequest,
  type CommitRequest,
  type DiffRequest,
  type GitCommit,
  type GitDiff,
  type GitPort,
  type GitRepository,
  type GitStatus,
  type GitWorktree,
  type ResetRequest,
  type WorktreeRequest,
} from '../ports/git.js';

import { PlatformError } from './errors.js';
import { DEFAULT_ENV_ALLOWLIST, runProcess, type ProcessResult } from './process.js';

export interface NodeGitPortOptions {
  readonly git?: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;

const isMissing = (cause: unknown): boolean =>
  cause instanceof Error && (cause as NodeJS.ErrnoException).code === 'ENOENT';

const samePath = (left: string, right: string): boolean => {
  const normalize = (value: string): string => path.normalize(path.resolve(value));
  return process.platform === 'win32'
    ? normalize(left).toLowerCase() === normalize(right).toLowerCase()
    : normalize(left) === normalize(right);
};

const portablePath = (value: string): string =>
  process.platform === 'win32' ? value.replaceAll('\\', '/') : value;

const parseNulPaths = (output: string, label: string): string[] => {
  const files = output
    .split('\0')
    .filter((entry) => entry.length > 0)
    .map(portablePath);
  const unique = [...new Set(files)].sort();
  if (unique.length !== files.length) {
    throw new PortError('io', `${label} returned duplicate paths`);
  }
  return unique;
};

const statusPaths = (output: string): string[] => {
  const entries = output.split('\0').filter((entry) => entry.length > 0);
  const files: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined || entry.length < 4 || entry[2] !== ' ') continue;
    const state = entry.slice(0, 2);
    const file = portablePath(entry.slice(3)).replace(/\/+$/, '');
    if (file.length > 0) files.push(file);
    if (/[RC]/.test(state)) {
      const original = entries[index + 1];
      if (original !== undefined && original.length > 0) {
        const renamed = portablePath(original).replace(/\/+$/, '');
        if (renamed.length > 0) files.push(renamed);
        index += 1;
      }
    }
  }
  return [...new Set(files)].sort();
};

const classifyGitFailure = (stderr: string): PortError => {
  const message = stderr.trim().slice(0, 2_000) || 'git command failed';
  if (
    /index\.lock|failed to write new index|permission denied|dubious ownership|unable to create|read-only file system/i.test(
      message,
    )
  ) {
    return new PortError('io', message);
  }
  const invalid =
    /not a git repository|not a valid object|invalid reference|unknown revision|bad revision|ambiguous argument|does not exist|invalid path|must be run in a work tree/i.test(
      message,
    );
  return new PortError(invalid ? 'invalid-input' : 'git-conflict', message);
};

const mapPlatform = (cause: unknown, label: string): PortError => {
  if (cause instanceof PortError) return cause;
  if (cause instanceof PlatformError)
    return new PortError('io', `${label}: ${cause.message}`, cause);
  return new PortError('io', `${label} failed`, cause);
};

/**
 * Git adapter for the local host. Every invocation is argv-based with `shell:false`; the adapter
 * never stashes, pushes or fetches. `reset` is limited to a linked worktree and refuses the main
 * checkout; force removal is only what the caller explicitly asks.
 */
export class NodeGitPort implements GitPort {
  private readonly git: string;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;

  constructor(options: NodeGitPortOptions = {}) {
    this.git = options.git ?? 'git';
    if (this.git.length === 0 || /[\0\r\n]/.test(this.git)) {
      throw new PortError('invalid-input', 'git executable is invalid');
    }
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1) {
      throw new PortError('invalid-input', 'git timeout must be a positive integer');
    }
    if (!Number.isInteger(this.maxOutputBytes) || this.maxOutputBytes < 1) {
      throw new PortError('invalid-input', 'git output limit must be a positive integer');
    }
  }

  async discover(cwd: string): Promise<GitRepository> {
    return this.settle('discover repository', async () => {
      const parsed = absolutePathSchema.safeParse(cwd);
      if (!parsed.success) throw new PortError('invalid-input', 'working directory is invalid');
      // One call answers the usual case; process startup dominates the cost of every Git query.
      const combined = await this.runGit(
        [
          'rev-parse',
          '--is-bare-repository',
          '--path-format=absolute',
          '--show-toplevel',
          '--git-common-dir',
          'HEAD',
        ],
        parsed.data,
        'repository',
      );
      const lines = combined.stdout.trimEnd().split(/\r?\n/);
      const [flag, topLevel, commonDir, commit] = lines;
      if (
        combined.code === 0 &&
        lines.length === 4 &&
        flag === 'false' &&
        topLevel !== undefined &&
        commonDir !== undefined
      ) {
        return gitRepositorySchema.parse({
          root: await this.real(topLevel, 'repository root'),
          commonDir: await this.real(commonDir, 'common directory'),
          head: gitObjectIdSchema.parse(commit),
          bare: false,
        });
      }
      const bareFlag = await this.gitText(
        ['rev-parse', '--is-bare-repository'],
        parsed.data,
        'bare flag',
      );
      const bare = bareFlag === 'true';
      const root = bare
        ? await this.gitText(
            ['rev-parse', '--path-format=absolute', '--git-dir'],
            parsed.data,
            'repository root',
          )
        : await this.gitText(['rev-parse', '--show-toplevel'], parsed.data, 'repository root');
      const common = await this.gitText(
        ['rev-parse', '--path-format=absolute', '--git-common-dir'],
        parsed.data,
        'common directory',
      );
      const head = await this.gitText(['rev-parse', 'HEAD'], parsed.data, 'HEAD');
      const realRoot = await this.real(root, 'repository root');
      const realCommon = await this.real(common, 'common directory');
      return gitRepositorySchema.parse({
        root: realRoot,
        commonDir: realCommon,
        head: gitObjectIdSchema.parse(head),
        bare,
      });
    });
  }

  async createWorktree(request: WorktreeRequest): Promise<GitWorktree> {
    return this.settle('create worktree', async () => {
      const parsed = worktreeRequestSchema.safeParse(request);
      if (!parsed.success) throw new PortError('invalid-input', 'worktree request is invalid');
      const targetPath = absolutePathSchema.safeParse(parsed.data.path);
      if (!targetPath.success) throw new PortError('invalid-input', 'worktree path is invalid');
      const requestedTarget = path.normalize(targetPath.data);
      const requestedParent = path.dirname(requestedTarget);
      const parentInfo = await lstat(requestedParent).catch((cause: unknown) => {
        throw mapPlatform(cause, 'worktree parent');
      });
      if (!parentInfo.isDirectory()) {
        throw new PortError('invalid-input', 'worktree parent is not a directory');
      }
      const parent = await this.real(requestedParent, 'worktree parent');
      const target = path.join(parent, path.basename(requestedTarget));
      const repository = await this.discover(parent);
      const refCheck = await this.runGit(
        ['check-ref-format', '--branch', parsed.data.branch],
        parent,
        'check branch',
      );
      if (refCheck.code !== 0) throw new PortError('invalid-input', 'branch name is not valid');
      try {
        await lstat(target);
        throw new PortError('git-conflict', 'worktree path already exists');
      } catch (cause) {
        if (cause instanceof PortError) throw cause;
        if (!isMissing(cause)) throw mapPlatform(cause, 'worktree path');
      }
      const baseCheck = await this.runGit(
        ['cat-file', '-e', `${parsed.data.base}^{commit}`],
        repository.root,
        'check base',
      );
      if (baseCheck.code !== 0) throw new PortError('invalid-input', 'base commit does not exist');
      const added = await this.runGit(
        ['worktree', 'add', '--no-track', '-b', parsed.data.branch, target, parsed.data.base],
        repository.root,
        'worktree add',
      );
      if (added.code !== 0) throw classifyGitFailure(added.stderr);
      const created = await this.discover(target);
      if (!samePath(created.root, target)) {
        throw new PortError('io', 'Git created a worktree at an unexpected path');
      }
      const branch = await this.gitText(['rev-parse', '--abbrev-ref', 'HEAD'], target, 'branch');
      if (branch !== parsed.data.branch) {
        throw new PortError('io', 'Git created a worktree on an unexpected branch');
      }
      return gitWorktreeSchema.parse({
        path: target,
        branch,
        base: parsed.data.base,
        head: created.head,
      });
    });
  }

  async removeWorktree(worktreePath: string, force: boolean): Promise<void> {
    return this.settle('remove worktree', async () => {
      const target = await this.real(worktreePath, 'worktree path');
      const repository = await this.discover(target);
      if (!samePath(repository.root, target)) {
        throw new PortError('invalid-input', 'path is not a worktree root');
      }
      await this.assertLinkedWorktree(target, repository, 'remove');
      const args = ['worktree', 'remove'];
      if (force) args.push('--force');
      args.push(target);
      // Git cannot delete a worktree while its own cwd is inside it on Windows.
      const removed = await this.runGit(args, path.dirname(target), 'worktree remove');
      if (removed.code !== 0) throw classifyGitFailure(removed.stderr);
    });
  }

  async commit(request: CommitRequest): Promise<GitCommit> {
    return this.settle('commit worktree', async () => {
      const parsed = commitRequestSchema.safeParse(request);
      if (!parsed.success) throw new PortError('invalid-input', 'commit request is invalid');
      const worktree = await this.real(parsed.data.worktree, 'worktree');
      const current = await this.discover(worktree);
      if (!samePath(current.root, worktree)) {
        throw new PortError('invalid-input', 'commit worktree must be a repository root');
      }
      if (parsed.data.expectedHead !== undefined && parsed.data.expectedHead !== current.head) {
        throw new PortError('git-conflict', 'worktree head does not match expectedHead');
      }
      if (parsed.data.paths.length === 0) {
        throw new PortError('invalid-input', 'commit requires at least one path');
      }
      const parent = current.head;
      const added = await this.runGit(['add', '--', ...parsed.data.paths], worktree, 'git add');
      if (added.code !== 0) throw classifyGitFailure(added.stderr);
      const commitArgs = ['commit', '--only'];
      if (/[\r\n]/.test(parsed.data.message)) {
        const messagePath = path.join(tmpdir(), `dk-commit-${randomUUID()}.txt`);
        await writeFile(messagePath, `${parsed.data.message}\n`, { encoding: 'utf8', mode: 0o600 });
        try {
          commitArgs.push('-F', messagePath);
          const committed = await this.runGit(
            [...commitArgs, '--', ...parsed.data.paths],
            worktree,
            'git commit',
          );
          if (committed.code !== 0) throw classifyGitFailure(committed.stderr);
        } finally {
          await rm(messagePath, { force: true }).catch(() => undefined);
        }
      } else {
        commitArgs.push('-m', parsed.data.message);
        const committed = await this.runGit(
          [...commitArgs, '--', ...parsed.data.paths],
          worktree,
          'git commit',
        );
        if (committed.code !== 0) throw classifyGitFailure(committed.stderr);
      }
      const after = await this.discover(worktree);
      if (after.head === parent) throw new PortError('git-conflict', 'Git did not create a commit');
      const changed = await this.runGit(
        ['diff-tree', '--no-commit-id', '--name-only', '-z', '-r', '--no-renames', after.head],
        worktree,
        'commit files',
      );
      if (changed.code !== 0) throw classifyGitFailure(changed.stderr);
      const filesChanged = parseNulPaths(changed.stdout, 'commit files').length;
      return gitCommitSchema.parse({
        parent,
        commit: after.head,
        filesChanged,
      });
    });
  }

  async cherryPick(request: CherryPickRequest): Promise<GitCommit> {
    return this.settle('cherry-pick commit', async () => {
      const parsed = cherryPickRequestSchema.safeParse(request);
      if (!parsed.success) throw new PortError('invalid-input', 'cherry-pick request is invalid');
      const worktree = await this.real(parsed.data.worktree, 'worktree');
      const current = await this.discover(worktree);
      if (!samePath(current.root, worktree)) {
        throw new PortError('invalid-input', 'cherry-pick worktree must be a repository root');
      }
      await this.assertLinkedWorktree(worktree, current, 'cherry-pick');
      if (parsed.data.expectedHead !== undefined && parsed.data.expectedHead !== current.head) {
        throw new PortError('git-conflict', 'worktree head does not match expectedHead');
      }
      const exists = await this.runGit(
        ['cat-file', '-e', `${parsed.data.commit}^{commit}`],
        worktree,
        'check cherry-pick commit',
      );
      if (exists.code !== 0) throw new PortError('invalid-input', 'commit does not exist');
      if (parsed.data.expectedHead !== undefined) {
        const before = await this.discover(worktree);
        if (before.head !== parsed.data.expectedHead) {
          throw new PortError('git-conflict', 'worktree head changed before cherry-pick');
        }
      }
      const picked = await this.runGit(
        ['cherry-pick', '--no-edit', parsed.data.commit],
        worktree,
        'git cherry-pick',
      );
      if (picked.code !== 0) {
        // The worktree is owned by the integration leader; aborting is the only safe recovery.
        const aborted = await this.runGit(
          ['cherry-pick', '--abort'],
          worktree,
          'abort cherry-pick',
        );
        if (aborted.code !== 0) {
          const recovered = await this.runGit(
            ['reset', '--hard', current.head],
            worktree,
            'recover cherry-pick',
          );
          const cleaned =
            recovered.code === 0
              ? await this.runGit(['clean', '-fd'], worktree, 'clean cherry-pick')
              : recovered;
          if (recovered.code !== 0 || cleaned.code !== 0) {
            throw new PortError('io', 'cherry-pick conflict could not be aborted');
          }
        }
        throw classifyGitFailure(picked.stderr);
      }
      const after = await this.discover(worktree);
      if (after.head === current.head) {
        throw new PortError('io', 'Git cherry-pick did not create a commit');
      }
      const changed = await this.runGit(
        ['diff-tree', '--no-commit-id', '--name-only', '-z', '-r', '--no-renames', after.head],
        worktree,
        'cherry-pick files',
      );
      if (changed.code !== 0) throw classifyGitFailure(changed.stderr);
      return gitCommitSchema.parse({
        parent: current.head,
        commit: after.head,
        filesChanged: parseNulPaths(changed.stdout, 'cherry-pick files').length,
      });
    });
  }

  async reset(request: ResetRequest): Promise<GitStatus> {
    return this.settle('reset worktree', async () => {
      const parsed = resetRequestSchema.safeParse(request);
      if (!parsed.success) throw new PortError('invalid-input', 'reset request is invalid');
      const worktree = await this.real(parsed.data.worktree, 'worktree');
      const current = await this.discover(worktree);
      if (!samePath(current.root, worktree)) {
        throw new PortError('invalid-input', 'reset worktree must be a repository root');
      }
      await this.assertLinkedWorktree(worktree, current, 'reset');
      if (parsed.data.expectedHead !== undefined && parsed.data.expectedHead !== current.head) {
        throw new PortError('git-conflict', 'worktree head does not match expectedHead');
      }
      const exists = await this.runGit(
        ['cat-file', '-e', `${parsed.data.commit}^{commit}`],
        worktree,
        'check reset commit',
      );
      if (exists.code !== 0) throw new PortError('invalid-input', 'commit does not exist');
      if (parsed.data.expectedHead !== undefined) {
        const before = await this.discover(worktree);
        if (before.head !== parsed.data.expectedHead) {
          throw new PortError('git-conflict', 'worktree head changed before reset');
        }
      }
      // The integration leader owns this disposable checkout; no user refs are moved.
      const reset = await this.runGit(
        ['reset', '--hard', parsed.data.commit],
        worktree,
        'git reset',
      );
      if (reset.code !== 0) throw classifyGitFailure(reset.stderr);
      // Validator output is untracked; the leader-owned checkout must be clean before retrying.
      const cleaned = await this.runGit(['clean', '-fd'], worktree, 'git clean');
      if (cleaned.code !== 0) throw classifyGitFailure(cleaned.stderr);
      return this.status(worktree);
    });
  }

  async diff(request: DiffRequest): Promise<GitDiff> {
    return this.settle('diff worktree', async () => {
      const parsed = diffRequestSchema.safeParse(request);
      if (!parsed.success) throw new PortError('invalid-input', 'diff request is invalid');
      const worktree = await this.real(parsed.data.worktree, 'worktree');
      const names = await this.runGit(
        [
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--name-only',
          '-z',
          parsed.data.base,
          parsed.data.result,
        ],
        worktree,
        'git diff names',
      );
      if (names.code !== 0) throw classifyGitFailure(names.stderr);
      const files = parseNulPaths(names.stdout, 'git diff names').map((file) =>
        this.repoRelative(file),
      );
      const outputPath = path.join(tmpdir(), `dk-diff-${randomUUID()}.patch`);
      let digest: string;
      try {
        const raw = await this.runGit(
          [
            'diff',
            '--no-ext-diff',
            '--no-textconv',
            '--no-renames',
            '--binary',
            `--output=${outputPath}`,
            parsed.data.base,
            parsed.data.result,
          ],
          worktree,
          'git diff bytes',
        );
        if (raw.code !== 0) throw classifyGitFailure(raw.stderr);
        digest = createHash('sha256')
          .update(await readFile(outputPath))
          .digest('hex');
      } finally {
        await rm(outputPath, { force: true }).catch(() => undefined);
      }
      return gitDiffSchema.parse({
        base: parsed.data.base,
        result: parsed.data.result,
        sha256: digest,
        filesChanged: files.length,
        files,
      });
    });
  }

  async status(worktreePath: string): Promise<GitStatus> {
    return this.settle('status worktree', async () => {
      const target = await this.real(worktreePath, 'worktree path');
      const repository = await this.discover(target);
      const raw = await this.runGit(
        ['-c', 'status.renames=false', 'status', '--porcelain=v1', '-z', '--untracked-files=all'],
        target,
        'git status',
      );
      if (raw.code !== 0) throw classifyGitFailure(raw.stderr);
      const files = statusPaths(raw.stdout).map((file) => this.repoRelative(file));
      return gitStatusSchema.parse({
        path: repository.root,
        head: repository.head,
        clean: files.length === 0,
        files,
      });
    });
  }

  private async assertLinkedWorktree(
    worktree: string,
    repository: GitRepository,
    label: string,
  ): Promise<void> {
    const gitDir = await this.real(
      await this.gitText(
        ['rev-parse', '--path-format=absolute', '--git-dir'],
        worktree,
        'worktree git dir',
      ),
      'worktree git dir',
    );
    if (samePath(gitDir, repository.commonDir)) {
      throw new PortError('invalid-input', `refusing to ${label} the main working tree`);
    }
  }

  private async real(value: string, label: string): Promise<string> {
    const parsed = absolutePathSchema.safeParse(value);
    if (!parsed.success) throw new PortError('invalid-input', `${label} is not absolute`);
    try {
      return await realpath(parsed.data);
    } catch (cause) {
      if (isMissing(cause)) throw new PortError('invalid-input', `${label} does not exist`, cause);
      throw mapPlatform(cause, label);
    }
  }

  private repoRelative(value: string): string {
    const normalized = portablePath(value).replace(/^\.\//, '');
    const parsed = absolutePathSchema.safeParse(normalized);
    if (parsed.success || normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
      throw new PortError('io', 'Git returned an absolute path for a repository-relative result');
    }
    return normalized;
  }

  private async settle<T>(label: string, operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (cause) {
      if (cause instanceof ZodError) {
        const issue = cause.issues[0];
        const detail =
          issue === undefined
            ? 'schema validation failed'
            : `${issue.path.map(String).join('.') || '<root>'}:${issue.message}`;
        throw new PortError('io', `${label} returned an invalid result (${detail})`, cause);
      }
      throw mapPlatform(cause, label);
    }
  }

  private async gitText(args: readonly string[], cwd: string, label: string): Promise<string> {
    const result = await this.runGit(args, cwd, label);
    if (result.code !== 0) throw classifyGitFailure(result.stderr);
    return result.stdout.trim();
  }

  private async runGit(
    args: readonly string[],
    cwd: string,
    label: string,
  ): Promise<ProcessResult> {
    let result: ProcessResult;
    try {
      result = await runProcess({
        command: this.git,
        args,
        cwd,
        envAllowlist: DEFAULT_ENV_ALLOWLIST,
        timeoutMs: this.timeoutMs,
        maxStdoutBytes: this.maxOutputBytes,
        maxStderrBytes: MAX_STDERR_BYTES,
      });
    } catch (cause) {
      throw mapPlatform(cause, label);
    }
    if (result.status !== 'exited') {
      throw new PortError(
        result.status === 'aborted' ? 'aborted' : 'io',
        `${label} did not exit (${result.status})`,
      );
    }
    if (result.outputTruncated) {
      throw new PortError('io', `${label} exceeded the configured output limit`);
    }
    return result;
  }
}
