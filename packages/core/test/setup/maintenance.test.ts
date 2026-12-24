import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_CONFIG,
  NodeSetupFs,
  applySetup,
  applyUninstall,
  applyUpdate,
  planSetup,
  planUninstall,
  planUpdate,
  type SetupFs,
} from '../../src/index.js';

const fs = new NodeSetupFs();
const NOW = new Date('2026-12-24T10:00:00.000Z');

interface Workspace {
  readonly root: string;
  readonly projectRoot: string;
  readonly homeDir: string;
}

const exists = async (target: string): Promise<boolean> =>
  fs.lstat(target).then(
    (kind) => kind !== undefined,
    () => false,
  );

const setup = async (workspace: Workspace, version: string) => {
  const plan = await planSetup({
    scope: 'project',
    projectRoot: workspace.projectRoot,
    homeDir: workspace.homeDir,
    version,
    mergeAgents: true,
    fs,
    now: () => NOW,
  });
  await applySetup(plan, { fs });
  return plan;
};

const updateOptions = (workspace: Workspace, targetVersion: string) => ({
  scope: 'project' as const,
  projectRoot: workspace.projectRoot,
  homeDir: workspace.homeDir,
  targetVersion,
  fs,
  now: () => NOW,
});

const uninstallOptions = (workspace: Workspace) => ({
  scope: 'project' as const,
  projectRoot: workspace.projectRoot,
  homeDir: workspace.homeDir,
  fs,
  now: () => NOW,
});

describe('setup update and uninstall', () => {
  let workspace: Workspace;

  beforeEach(async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omd maintenance '));
    const projectRoot = path.join(root, 'project');
    const homeDir = path.join(root, 'home');
    await mkdir(projectRoot, { recursive: true });
    await mkdir(homeDir, { recursive: true });
    workspace = { root, projectRoot, homeDir };
    await writeFile(path.join(projectRoot, 'AGENTS.md'), '# Mine\n\nKeep me.\n', 'utf8');
  });

  afterEach(async () => {
    await rm(workspace.root, { recursive: true, force: true });
  });

  it('updates an owned install and records a committed transaction', async () => {
    await setup(workspace, '0.1.0');
    const plan = await planUpdate(updateOptions(workspace, '0.2.0'));
    expect(plan.kind).toBe('upgrade');
    expect(plan.changed).toBe(true);
    expect(plan.setup.nextAgents).toContain('Oh My Droid 0.2.0');

    const result = await applyUpdate(plan, { fs, now: () => NOW });
    expect(result.changed).toBe(true);
    expect(result.fromVersion).toBe('0.1.0');
    expect(result.toVersion).toBe('0.2.0');
    expect(result.transactionDirectory).toBeDefined();

    const manifest = JSON.parse(await readFile(plan.paths.manifestPath, 'utf8')) as {
      pluginVersion?: string;
    };
    expect(manifest.pluginVersion).toBe('0.2.0');
    const agents = await readFile(plan.paths.agentsPath, 'utf8');
    expect(agents).toContain('Oh My Droid 0.2.0');
    expect(agents.startsWith('# Mine\n\nKeep me.\n')).toBe(true);

    const metadataPath = path.join(result.transactionDirectory ?? '', 'snapshot.json');
    const metadata = JSON.parse(await readFile(metadataPath, 'utf8')) as { phase?: string };
    expect(metadata.phase).toBe('committed');

    const repeat = await planUpdate(updateOptions(workspace, '0.2.0'));
    expect(repeat.kind).toBe('reinstall');
    expect(repeat.changed).toBe(false);
    const repeatResult = await applyUpdate(repeat, { fs });
    expect(repeatResult.transactionDirectory).toBeUndefined();
  });

  it('refuses a missing manifest, a version mismatch, and a semver downgrade', async () => {
    await expect(planUpdate(updateOptions(workspace, '0.2.0'))).rejects.toMatchObject({
      code: 'conflict',
      reason: 'manifest-missing',
    });

    await setup(workspace, '0.2.0');
    await expect(
      planUpdate({
        ...updateOptions(workspace, '0.3.0'),
        expectedVersion: '9.9.9',
      }),
    ).rejects.toMatchObject({ code: 'conflict', reason: 'version-mismatch' });

    await expect(
      planUpdate({
        ...updateOptions(workspace, '0.1.0'),
        expectedVersion: '0.2.0',
      }),
    ).rejects.toMatchObject({ code: 'conflict', reason: 'unsupported-downgrade' });

    const allowed = await planUpdate({
      ...updateOptions(workspace, '0.1.0'),
      expectedVersion: '0.2.0',
      allowDowngrade: true,
    });
    expect(allowed.kind).toBe('downgrade');
  });

  it('restores the pre-update files when the update fails after a write', async () => {
    const first = await setup(workspace, '0.1.0');
    const beforeAgents = await readFile(first.paths.agentsPath, 'utf8');
    const beforeManifest = await readFile(first.paths.manifestPath, 'utf8');
    const plan = await planUpdate(updateOptions(workspace, '0.2.0'));
    const manifestPath = plan.paths.manifestPath;

    let failed = false;
    const failingFs: SetupFs = {
      readFile: (target) => fs.readFile(target),
      writeFileAtomic: async (target, contents) => {
        if (target === manifestPath && !failed) {
          failed = true;
          throw new Error('simulated manifest write failure');
        }
        await fs.writeFileAtomic(target, contents);
      },
      removeFile: (target) => fs.removeFile(target),
      mkdir: (target) => fs.mkdir(target),
      lstat: (target) => fs.lstat(target),
      realpath: (target) => fs.realpath(target),
    };

    await expect(applyUpdate(plan, { fs: failingFs, now: () => NOW })).rejects.toMatchObject({
      code: 'io',
    });
    expect(await readFile(first.paths.agentsPath, 'utf8')).toBe(beforeAgents);
    expect(await readFile(manifestPath, 'utf8')).toBe(beforeManifest);
    expect(failed).toBe(true);

    const backups = await readdir(first.paths.backupsDir);
    const transaction = backups.find((name) => name.startsWith('update-'));
    expect(transaction).toBeDefined();
    const metadata = JSON.parse(
      await readFile(path.join(first.paths.backupsDir, transaction ?? '', 'snapshot.json'), 'utf8'),
    ) as { phase?: string };
    expect(metadata.phase).toBe('rolled-back');
  });

  it('removes an AGENTS.md file that setup created and left otherwise empty', async () => {
    const createdRoot = await mkdtemp(path.join(tmpdir(), 'omd created agents '));
    try {
      const projectRoot = path.join(createdRoot, 'project');
      const homeDir = path.join(createdRoot, 'home');
      await mkdir(projectRoot, { recursive: true });
      await mkdir(homeDir, { recursive: true });
      const setupPlan = await planSetup({
        scope: 'project',
        projectRoot,
        homeDir,
        version: '0.1.0',
        mergeAgents: true,
        fs,
        now: () => NOW,
      });
      await applySetup(setupPlan, { fs });
      expect(await exists(path.join(projectRoot, 'AGENTS.md'))).toBe(true);
      const plan = await planUninstall({
        scope: 'project',
        projectRoot,
        homeDir,
        fs,
        now: () => NOW,
      });
      expect(plan.removeAgentsFile).toBe(true);
      const result = await applyUninstall(plan, { fs, now: () => NOW });
      expect(result.removedAgentsFile).toBe(true);
      expect(await exists(path.join(projectRoot, 'AGENTS.md'))).toBe(false);
      expect(await exists(path.join(projectRoot, '.omd', 'install.json'))).toBe(false);
    } finally {
      await rm(createdRoot, { recursive: true, force: true });
    }
  });

  it('does not overwrite a concurrent edit when rollback cannot prove ownership', async () => {
    const first = await setup(workspace, '0.1.0');
    const plan = await planUpdate(updateOptions(workspace, '0.2.0'));
    let failed = false;
    const failingFs: SetupFs = {
      readFile: (target) => fs.readFile(target),
      writeFileAtomic: async (target, contents) => {
        if (target === plan.paths.manifestPath && !failed) {
          failed = true;
          await writeFile(first.paths.agentsPath, '# Concurrent user edit\n', 'utf8');
          throw new Error('simulated manifest write failure');
        }
        await fs.writeFileAtomic(target, contents);
      },
      removeFile: (target) => fs.removeFile(target),
      mkdir: (target) => fs.mkdir(target),
      lstat: (target) => fs.lstat(target),
      realpath: (target) => fs.realpath(target),
    };

    await expect(applyUpdate(plan, { fs: failingFs, now: () => NOW })).rejects.toMatchObject({
      code: 'conflict',
      reason: 'rollback-failed',
    });
    expect(await readFile(first.paths.agentsPath, 'utf8')).toBe('# Concurrent user edit\n');
    const backups = await readdir(first.paths.backupsDir);
    const transaction = backups.find((name) => name.startsWith('update-'));
    const metadata = JSON.parse(
      await readFile(path.join(first.paths.backupsDir, transaction ?? '', 'snapshot.json'), 'utf8'),
    ) as { phase?: string };
    expect(metadata.phase).toBe('rollback-conflict');
  });

  it('uninstalls only owned artifacts and preserves user files', async () => {
    await setup(workspace, '0.1.0');
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    const settingsPath = path.join(workspace.projectRoot, '.omd', 'settings.json');
    const manifestPath = path.join(workspace.projectRoot, '.omd', 'install.json');
    const agentsWithBlock = await readFile(agentsPath, 'utf8');

    const plan = await planUninstall(uninstallOptions(workspace));
    expect(plan.changed).toBe(true);
    expect(plan.removeSettings).toBe(true);
    expect(plan.removeManifest).toBe(true);
    expect(plan.actions.map((action) => action.kind)).toEqual([
      'remove-agents-block',
      'remove-settings',
      'remove-manifest',
    ]);
    const result = await applyUninstall(plan, { fs, now: () => NOW });
    expect(result.removedAgentsBlock).toBe(true);
    expect(result.removedSettings).toBe(true);
    expect(result.removedManifest).toBe(true);
    expect(await readFile(agentsPath, 'utf8')).toBe('# Mine\n\nKeep me.\n');
    expect(await exists(settingsPath)).toBe(false);
    expect(await exists(manifestPath)).toBe(false);
    expect(agentsWithBlock).toContain('Oh My Droid 0.1.0');

    const second = await planUninstall(uninstallOptions(workspace));
    expect(second.changed).toBe(false);
    const secondResult = await applyUninstall(second, { fs });
    expect(secondResult.changed).toBe(false);
    expect(await readFile(agentsPath, 'utf8')).toBe('# Mine\n\nKeep me.\n');
  });

  it('preserves modified settings and user-owned settings during uninstall', async () => {
    await setup(workspace, '0.1.0');
    const settingsPath = path.join(workspace.projectRoot, '.omd', 'settings.json');
    const modified = `${await readFile(settingsPath, 'utf8')}\n`;
    await writeFile(settingsPath, modified, 'utf8');

    const plan = await planUninstall(uninstallOptions(workspace));
    expect(plan.removeSettings).toBe(false);
    expect(plan.actions).toContainEqual(
      expect.objectContaining({ kind: 'preserve-settings', path: settingsPath }),
    );
    await applyUninstall(plan, { fs, now: () => NOW });
    expect(await readFile(settingsPath, 'utf8')).toBe(modified);

    const otherRoot = await mkdtemp(path.join(tmpdir(), 'omd user settings '));
    try {
      const otherProject = path.join(otherRoot, 'project');
      const otherHome = path.join(otherRoot, 'home');
      await mkdir(otherProject, { recursive: true });
      await mkdir(otherHome, { recursive: true });
      await writeFile(path.join(otherProject, 'AGENTS.md'), '# User\n', 'utf8');
      const existingSettings = path.join(otherProject, '.omd', 'settings.json');
      await mkdir(path.dirname(existingSettings), { recursive: true });
      const userSettings = `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`;
      await writeFile(existingSettings, userSettings, 'utf8');
      const userSetup = await planSetup({
        scope: 'project',
        projectRoot: otherProject,
        homeDir: otherHome,
        version: '0.1.0',
        mergeAgents: true,
        fs,
        now: () => NOW,
      });
      await applySetup(userSetup, { fs });
      const userPlan = await planUninstall({
        scope: 'project',
        projectRoot: otherProject,
        homeDir: otherHome,
        fs,
        now: () => NOW,
      });
      expect(userPlan.removeSettings).toBe(false);
      await applyUninstall(userPlan, { fs, now: () => NOW });
      expect(await readFile(existingSettings, 'utf8')).toBe(userSettings);
    } finally {
      await rm(otherRoot, { recursive: true, force: true });
    }
  });

  it('refuses to uninstall after a dirty managed block and leaves unmanaged files alone', async () => {
    await setup(workspace, '0.1.0');
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    const before = await readFile(agentsPath, 'utf8');
    await writeFile(agentsPath, before.replace('Keep runtime state', 'User edit'), 'utf8');
    const dirty = await readFile(agentsPath, 'utf8');
    await expect(planUninstall(uninstallOptions(workspace))).rejects.toMatchObject({
      code: 'conflict',
      reason: 'managed-block-modified',
    });
    expect(await readFile(agentsPath, 'utf8')).toBe(dirty);

    const unmanagedRoot = await mkdtemp(path.join(tmpdir(), 'omd unmanaged '));
    try {
      await writeFile(path.join(unmanagedRoot, 'AGENTS.md'), '# Unmanaged\n', 'utf8');
      const plan = await planUninstall({
        scope: 'project',
        projectRoot: unmanagedRoot,
        homeDir: workspace.homeDir,
        fs,
      });
      expect(plan.changed).toBe(false);
      await applyUninstall(plan, { fs });
      expect(await readFile(path.join(unmanagedRoot, 'AGENTS.md'), 'utf8')).toBe('# Unmanaged\n');
    } finally {
      await rm(unmanagedRoot, { recursive: true, force: true });
    }
  });
});
