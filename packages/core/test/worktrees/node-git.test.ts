import { access, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { NodeGitPort } from '../../src/platform/git.js';
import { DEFAULT_ENV_ALLOWLIST, runProcess } from '../../src/platform/process.js';
import { ManualClock } from '../../src/testing/index.js';
import { WorktreeManager } from '../../src/worktrees/index.js';

const RUN_ID = '22222222-2222-4222-8222-222222222222';
const TASK_ID = 'T030-node-git';

interface RepoFixture {
  readonly workspace: string;
  readonly repo: string;
  readonly head: string;
  readonly port: NodeGitPort;
  readonly manager: WorktreeManager;
}

const fixtures: RepoFixture[] = [];
let gitAvailable = false;
const realGitEnabled = process.env['OMD_TEST_GIT'] === '1';
const describeRealGit = realGitEnabled ? describe : describe.skip;

const git = async (cwd: string, args: readonly string[]): Promise<string> => {
  const result = await runProcess({
    command: 'git',
    args,
    cwd,
    envAllowlist: DEFAULT_ENV_ALLOWLIST,
    timeoutMs: 60_000,
    maxStdoutBytes: 2 * 1024 * 1024,
  });
  if (result.status !== 'exited' || result.code !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
};

const cleanup = (workspace: string): Promise<void> =>
  rm(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => cleanup(fixture.workspace)));
});

afterAll(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => cleanup(fixture.workspace)));
});

const createRepo = async (): Promise<RepoFixture> => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'omd-node-git-'));
  const repo = path.join(workspace, 'repo');
  await mkdir(repo);
  await git(repo, ['init', '-q']);
  await git(repo, ['config', 'user.email', 'omd-test@example.invalid']);
  await git(repo, ['config', 'user.name', 'OMD Test']);
  await git(repo, ['config', 'core.autocrlf', 'false']);
  await git(repo, ['config', 'commit.gpgsign', 'false']);
  await writeFile(path.join(repo, 'README.md'), '# fixture\n');
  await mkdir(path.join(repo, 'src'));
  await writeFile(path.join(repo, 'src', 'app.ts'), 'export const value = 1;\n');
  await git(repo, ['add', '-A']);
  await git(repo, ['commit', '-q', '-m', 'test: fixture']);
  const head = await git(repo, ['rev-parse', 'HEAD']);
  const port = new NodeGitPort();
  const manager = new WorktreeManager(repo, {
    git: port,
    clock: new ManualClock('2026-01-02T00:00:00.000Z'),
    newWorktreeId: () => 'w-node0001',
  });
  const fixture = { workspace, repo, head, port, manager };
  fixtures.push(fixture);
  return fixture;
};

describeRealGit('NodeGitPort with a real repository', () => {
  beforeAll(async () => {
    const result = await runProcess({
      command: 'git',
      args: ['--version'],
      cwd: tmpdir(),
      envAllowlist: DEFAULT_ENV_ALLOWLIST,
      timeoutMs: 10_000,
    }).catch(() => undefined);
    gitAvailable = result?.status === 'exited' && result.code === 0;
  });

  it('creates, inspects, commits and removes a linked worktree', async (context) => {
    if (!gitAvailable) context.skip();
    const { repo, head, port, manager } = await createRepo();
    const record = await manager.create({
      runId: RUN_ID,
      taskId: TASK_ID,
      writePaths: ['src'],
      base: head,
    });

    expect(record).toMatchObject({ status: 'ready', base: head, head });
    expect((await port.status(record.path)).clean).toBe(true);
    await expect(manager.verifyScope(record.worktreeId)).resolves.toMatchObject({
      clean: true,
      files: [],
    });
    const gitPath = record.path.replaceAll('\\', '/');
    expect(await git(repo, ['worktree', 'list', '--porcelain'])).toContain(gitPath);

    await writeFile(path.join(record.path, 'README.md'), '# changed\n');
    await expect(manager.verifyScope(record.worktreeId)).rejects.toMatchObject({
      code: 'scope-violation',
    });
    await writeFile(path.join(record.path, 'README.md'), '# fixture\n');

    await writeFile(path.join(record.path, 'src', 'app.ts'), 'export const value = 2;\n');
    const commit = await port.commit({
      worktree: record.path,
      message: 'feat: change the value',
      paths: ['src/app.ts'],
      expectedHead: head,
    });
    const scope = await manager.verifyScope(record.worktreeId, commit.commit);
    expect(scope.files).toEqual(['src/app.ts']);
    expect(scope.head).toBe(commit.commit);

    // `.omd/` is deliberately not ignored: OMD-owned state must not freeze parallel creation.
    const secondManager = new WorktreeManager(repo, {
      git: port,
      clock: new ManualClock('2026-01-02T00:00:00.000Z'),
      newWorktreeId: () => 'w-node0002',
    });
    const second = await secondManager.create({
      runId: RUN_ID,
      taskId: TASK_ID,
      writePaths: ['src'],
    });
    expect(second.status).toBe('ready');
    await secondManager.remove(second.worktreeId, true);

    const removed = await manager.remove(record.worktreeId, false);
    expect(removed.status).toBe('removed');
    await expect(access(record.path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await git(repo, ['worktree', 'list', '--porcelain'])).not.toContain(gitPath);
    await expect(port.removeWorktree(repo, true)).rejects.toMatchObject({
      code: 'invalid-input',
    });
  }, 180_000);

  it('fails closed on a dirty base and never stashes local work', async (context) => {
    if (!gitAvailable) context.skip();
    const { repo, head, manager } = await createRepo();
    const stashBefore = await git(repo, ['stash', 'list']);
    await writeFile(path.join(repo, 'README.md'), '# local edit\n');

    await expect(
      manager.create({ runId: RUN_ID, taskId: TASK_ID, writePaths: ['src'] }),
    ).rejects.toMatchObject({ code: 'dirty-base' });
    expect(await readFile(path.join(repo, 'README.md'), 'utf8')).toBe('# local edit\n');
    expect(stashBefore).toBe('');
    expect(await git(repo, ['stash', 'list'])).toBe('');
    expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(head);
    expect(await git(repo, ['status', '--porcelain'])).toContain('README.md');
    await expect(stat(path.join(repo, '.omd'))).rejects.toMatchObject({ code: 'ENOENT' });
  }, 180_000);

  it('requires explicit force to remove a dirty worktree', async (context) => {
    if (!gitAvailable) context.skip();
    const { repo, head, manager } = await createRepo();
    const record = await manager.create({
      runId: RUN_ID,
      taskId: TASK_ID,
      writePaths: ['src'],
    });
    await writeFile(path.join(record.path, 'src', 'app.ts'), 'dirty\n');

    await expect(manager.remove(record.worktreeId)).rejects.toMatchObject({
      code: 'dirty-worktree',
    });
    expect(await readFile(path.join(record.path, 'src', 'app.ts'), 'utf8')).toBe('dirty\n');
    expect(await git(record.path, ['stash', 'list'])).toBe('');

    await manager.remove(record.worktreeId, true);
    await expect(access(record.path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await git(repo, ['show-ref', '--verify', `refs/heads/${record.branch}`])).toContain(
      record.branch,
    );
    expect(head).toHaveLength(40);
  }, 180_000);

  it('rejects a worktree root junction before Git runs', async (context) => {
    if (!gitAvailable) context.skip();
    const { workspace, repo, manager } = await createRepo();
    const outside = path.join(workspace, 'outside');
    await mkdir(outside);
    await mkdir(path.join(repo, '.omd'));
    await symlink(outside, path.join(repo, '.omd', 'worktrees'), 'junction');

    await expect(
      manager.create({ runId: RUN_ID, taskId: TASK_ID, writePaths: ['src'] }),
    ).rejects.toMatchObject({ code: 'path-escape' });
    await expect(stat(path.join(outside, 'w-node0001'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await git(repo, ['worktree', 'list', '--porcelain'])).not.toContain('w-node0001');
  }, 180_000);

  it('reports a Git branch conflict and leaves one main worktree', async (context) => {
    if (!gitAvailable) context.skip();
    const { repo, manager } = await createRepo();
    await git(repo, ['branch', 'omd/taken', 'HEAD']);

    await expect(
      manager.create({
        runId: RUN_ID,
        taskId: TASK_ID,
        writePaths: ['src'],
        branch: 'omd/taken',
      }),
    ).rejects.toMatchObject({ code: 'git-conflict' });
    const list = await git(repo, ['worktree', 'list', '--porcelain']);
    expect(list.match(/^worktree /gm)).toHaveLength(1);
  }, 180_000);
});
