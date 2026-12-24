import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ManualClock, FakeGit } from '../../src/testing/index.js';
import {
  WorktreeManager,
  worktreeRecordSchema,
  type WorktreeManagerOptions,
} from '../../src/worktrees/index.js';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const BASE = 'a'.repeat(40);
const TASK_ID = 'T030-worktrees';

interface Fixture {
  readonly workspace: string;
  readonly project: string;
  readonly git: FakeGit;
  readonly clock: ManualClock;
  readonly manager: WorktreeManager;
}

const fixtures: Fixture[] = [];

const createFixture = async (
  options: Partial<WorktreeManagerOptions> & { id?: string } = {},
): Promise<Fixture> => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'omd-worktrees-'));
  const project = path.join(workspace, 'project');
  await mkdir(project);
  const git = new FakeGit({
    root: project,
    commonDir: path.join(project, '.git'),
    head: BASE,
  });
  const clock = new ManualClock('2026-01-01T00:00:00.000Z');
  const { id, ...managerOptions } = options;
  const manager = new WorktreeManager(project, {
    git,
    clock,
    verifyCheckout: false,
    newWorktreeId: () => id ?? 'w-abcdef12',
    ...managerOptions,
  });
  const fixture = { workspace, project, git, clock, manager };
  fixtures.push(fixture);
  return fixture;
};

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((fixture) => rm(fixture.workspace, { recursive: true, force: true })),
  );
});

describe('WorktreeManager', () => {
  it('pins the base and enforces the task write scope on status and committed diffs', async () => {
    const { git, manager } = await createFixture();
    const record = await manager.create({
      runId: RUN_ID,
      taskId: TASK_ID,
      writePaths: ['src'],
    });

    expect(worktreeRecordSchema.parse(record)).toMatchObject({
      status: 'ready',
      base: BASE,
      head: BASE,
      path: path.join(record.repositoryRoot, '.omd', 'worktrees', 'w-abcdef12', 'repo'),
    });
    expect(record.branch).toMatch(/^omd\/t030-worktrees-[a-z0-9]+$/);
    expect(record.writePaths).toEqual(['src']);

    git.markDirty(record.path, ['src/core.ts']);
    await expect(manager.verifyScope('w-abcdef12')).resolves.toMatchObject({
      files: ['src/core.ts'],
      clean: false,
    });

    git.markDirty(record.path, ['src/core.ts', 'lib/escape.ts']);
    await expect(manager.verifyScope('w-abcdef12')).rejects.toMatchObject({
      code: 'scope-violation',
    });

    const commit = await git.commit({
      worktree: record.path,
      message: 'feat: scoped change',
      paths: ['src/core.ts'],
    });
    await expect(manager.verifyScope('w-abcdef12', commit.commit)).resolves.toMatchObject({
      files: ['src/core.ts'],
      clean: false,
      head: commit.commit,
    });

    const escaping = await git.commit({
      worktree: record.path,
      message: 'feat: out-of-scope change',
      paths: ['lib/escape.ts'],
    });
    await expect(manager.verifyScope('w-abcdef12', commit.commit)).rejects.toMatchObject({
      code: 'stale-result',
    });
    await expect(manager.verifyScope('w-abcdef12')).rejects.toMatchObject({
      code: 'scope-violation',
    });
    expect(escaping.commit).not.toBe(commit.commit);
  });

  it('rejects an explicit base that is not the current head', async () => {
    const { project, manager } = await createFixture();
    await expect(
      manager.create({
        runId: RUN_ID,
        taskId: TASK_ID,
        writePaths: ['src'],
        base: 'b'.repeat(40),
      }),
    ).rejects.toMatchObject({ code: 'base-mismatch' });
    await expect(stat(path.join(project, '.omd'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses to create from a dirty base without changing the checkout', async () => {
    const { git, project, manager } = await createFixture();
    await writeFile(path.join(project, 'README.md'), 'local work\n');
    git.markDirty(project, ['README.md']);

    await expect(
      manager.create({ runId: RUN_ID, taskId: TASK_ID, writePaths: ['src'] }),
    ).rejects.toMatchObject({ code: 'dirty-base' });
    await expect(stat(path.join(project, 'README.md'))).resolves.toBeDefined();
    await expect(stat(path.join(project, '.omd'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports a Git branch conflict and records the failed attempt', async () => {
    let nextId = 'w-abcdef12';
    const { project, manager } = await createFixture({ newWorktreeId: () => nextId });
    await manager.create({
      runId: RUN_ID,
      taskId: TASK_ID,
      writePaths: ['src'],
      branch: 'omd/taken',
    });

    nextId = 'w-abcdef13';
    const error = await manager
      .create({
        runId: RUN_ID,
        taskId: TASK_ID,
        writePaths: ['src'],
        branch: 'omd/taken',
      })
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: 'git-conflict' });
    await expect(manager.load('w-abcdef13')).rejects.toMatchObject({
      code: 'worktree-missing',
    });
    const failed = worktreeRecordSchema.parse(
      JSON.parse(
        await readFile(
          path.join(project, '.omd', 'worktrees', 'w-abcdef13', 'worktree.json'),
          'utf8',
        ),
      ) as unknown,
    );
    expect(failed).toMatchObject({ status: 'failed', failureCode: 'git-conflict' });
  });

  it('refuses non-forced cleanup of a dirty worktree and keeps it inspectable', async () => {
    const { git, manager } = await createFixture();
    const record = await manager.create({
      runId: RUN_ID,
      taskId: TASK_ID,
      writePaths: ['src'],
    });
    git.markDirty(record.path, ['src/core.ts']);

    await expect(manager.remove('w-abcdef12')).rejects.toMatchObject({
      code: 'dirty-worktree',
    });
    await expect(manager.load('w-abcdef12')).resolves.toMatchObject({ status: 'ready' });

    const removed = await manager.remove('w-abcdef12', true);
    expect(removed).toMatchObject({ status: 'removed' });
    await expect(manager.load('w-abcdef12')).rejects.toMatchObject({
      code: 'worktree-missing',
    });
  });

  it('rejects a junction that redirects the worktree root outside the repository', async () => {
    const { workspace, project, manager } = await createFixture();
    const outside = path.join(workspace, 'outside');
    await mkdir(outside);
    await mkdir(path.join(project, '.omd'));
    await symlink(outside, path.join(project, '.omd', 'worktrees'), 'junction');

    await expect(
      manager.create({ runId: RUN_ID, taskId: TASK_ID, writePaths: ['src'] }),
    ).rejects.toMatchObject({ code: 'path-escape' });
    await expect(stat(path.join(outside, 'w-abcdef12'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects an unsafe branch and a worktree id that is already in use', async () => {
    const { manager } = await createFixture();
    await expect(
      manager.create({
        runId: RUN_ID,
        taskId: TASK_ID,
        writePaths: ['src'],
        branch: 'omd/../escape',
      }),
    ).rejects.toMatchObject({ code: 'invalid-input' });

    await manager.create({ runId: RUN_ID, taskId: TASK_ID, writePaths: ['src'] });
    await expect(
      manager.create({ runId: RUN_ID, taskId: TASK_ID, writePaths: ['src'] }),
    ).rejects.toMatchObject({ code: 'worktree-exists' });
  });
});
