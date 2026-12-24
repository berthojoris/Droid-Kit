import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_CONFIG,
  MANAGED_BLOCK_END,
  MANAGED_BLOCK_START,
  NodeSetupFs,
  applySetup,
  planSetup,
  type SetupPlan,
} from '../../src/index.js';

const fs = new NodeSetupFs();
const NOW = new Date('2026-12-24T08:53:02.123Z');

interface Workspace {
  readonly root: string;
  readonly projectRoot: string;
  readonly homeDir: string;
}

const exists = async (target: string): Promise<boolean> => {
  try {
    await lstat(target);
    return true;
  } catch {
    return false;
  }
};

const read = async (target: string): Promise<string> => readFile(target, 'utf8');

const setup = async (
  workspace: Workspace,
  overrides: Partial<Parameters<typeof planSetup>[0]> = {},
): Promise<SetupPlan> =>
  planSetup({
    scope: 'project',
    projectRoot: workspace.projectRoot,
    homeDir: workspace.homeDir,
    version: '0.1.0',
    fs,
    now: () => NOW,
    ...overrides,
  });

const apply = async (plan: SetupPlan): Promise<Awaited<ReturnType<typeof applySetup>>> =>
  applySetup(plan, { fs });

const requirePath = (value: string | undefined): string => {
  if (value === undefined) throw new Error('expected a path');
  return value;
};

describe('setup planning and application', () => {
  let workspace: Workspace;

  beforeEach(async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'omd setup '));
    const projectRoot = path.join(root, 'project');
    const homeDir = path.join(root, 'home');
    await mkdir(projectRoot, { recursive: true });
    await mkdir(homeDir, { recursive: true });
    workspace = { root, projectRoot, homeDir };
  });

  afterEach(async () => {
    await rm(workspace.root, { recursive: true, force: true });
  });

  it('appends an owned block, backs up AGENTS.md, and records the manifest', async () => {
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    const original = '# Mine\r\n\r\nKeep me\r\n';
    await writeFile(agentsPath, original, 'utf8');

    const plan = await setup(workspace, { mergeAgents: true });
    expect(plan.changed).toBe(true);
    expect(plan.nextAgents).toContain(MANAGED_BLOCK_START);
    expect(plan.nextAgents).toContain('\r\n## Oh My Droid\r\n');
    expect(await exists(plan.paths.settingsPath)).toBe(false);
    expect(await exists(plan.paths.manifestPath)).toBe(false);
    expect(await exists(requirePath(plan.backupPath))).toBe(false);

    const result = await apply(plan);
    const after = await read(agentsPath);
    expect(after.startsWith(original)).toBe(true);
    expect(after).toContain(MANAGED_BLOCK_START);
    expect(after).toContain(MANAGED_BLOCK_END);
    expect(after.endsWith('\r\n')).toBe(true);
    expect(await read(requirePath(result.backupPath))).toBe(original);

    const settings = JSON.parse(await read(plan.paths.settingsPath)) as unknown;
    expect(settings).toMatchObject(DEFAULT_CONFIG);
    const manifest = JSON.parse(await read(plan.paths.manifestPath)) as Record<string, unknown>;
    expect(manifest['scope']).toBe('project');
    expect(manifest['mergeAgents']).toBe(true);
    expect(manifest['agents']).toMatchObject({ path: agentsPath });
    expect(manifest['settings']).toMatchObject({ path: plan.paths.settingsPath, created: true });

    const second = await setup(workspace, { mergeAgents: true });
    expect(second.changed).toBe(false);
    const resultAgain = await apply(second);
    expect(resultAgain.backupPath).toBeUndefined();
    expect(await read(agentsPath)).toBe(after);
    const backups = await readFile(plan.paths.manifestPath, 'utf8');
    expect(JSON.parse(backups)).toMatchObject({ backups: [result.backupPath] });
  });

  it('does not create AGENTS.md without an explicit or persisted merge opt-in', async () => {
    const plan = await setup(workspace);
    expect(plan.mergeAgents).toBeNull();
    expect(plan.nextAgents).toBeUndefined();
    await apply(plan);
    expect(await exists(path.join(workspace.projectRoot, 'AGENTS.md'))).toBe(false);
    const manifest = JSON.parse(await read(plan.paths.manifestPath)) as Record<string, unknown>;
    expect(manifest['mergeAgents']).toBeNull();
    expect(manifest['agents']).toBeNull();
  });

  it('fails closed on a malformed ownership manifest', async () => {
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    const manifestPath = path.join(workspace.projectRoot, '.omd', 'install.json');
    await writeFile(agentsPath, '# Mine\n', 'utf8');
    await mkdir(path.dirname(manifestPath), { recursive: true });
    await writeFile(manifestPath, '{ not json\n', 'utf8');

    await expect(setup(workspace, { mergeAgents: true })).rejects.toMatchObject({
      code: 'conflict',
      reason: 'manifest-invalid',
    });
    expect(await read(agentsPath)).toBe('# Mine\n');
    expect(await read(manifestPath)).toBe('{ not json\n');
  });

  it('preserves a valid existing settings file and does not claim it was created', async () => {
    const settings = {
      ...DEFAULT_CONFIG,
      execution: { ...DEFAULT_CONFIG.execution, maxWorkers: 2 },
    };
    const settingsPath = path.join(workspace.projectRoot, '.omd', 'settings.json');
    await mkdir(path.dirname(settingsPath), { recursive: true });
    const raw = `${JSON.stringify(settings, null, 2)}\n`;
    await writeFile(settingsPath, raw, 'utf8');

    const plan = await setup(workspace, { mergeAgents: false });
    expect(plan.nextSettings).toBeUndefined();
    expect(plan.actions.some((action) => action.kind === 'create-settings')).toBe(false);
    await apply(plan);

    expect(await read(settingsPath)).toBe(raw);
    const manifest = JSON.parse(await read(plan.paths.manifestPath)) as Record<string, unknown>;
    expect(manifest['settings']).toMatchObject({ path: settingsPath, created: false });
    expect(await exists(path.join(workspace.projectRoot, 'AGENTS.md'))).toBe(false);
  });

  it('stops on invalid settings without touching AGENTS.md', async () => {
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    const settingsPath = path.join(workspace.projectRoot, '.omd', 'settings.json');
    await writeFile(agentsPath, '# Mine\n', 'utf8');
    await mkdir(path.dirname(settingsPath), { recursive: true });
    await writeFile(settingsPath, '{ "schemaVersion": 99 }\n', 'utf8');

    await expect(setup(workspace, { mergeAgents: true })).rejects.toMatchObject({
      code: 'conflict',
      reason: 'settings-invalid',
    });
    expect(await read(agentsPath)).toBe('# Mine\n');
    expect(await exists(path.join(workspace.projectRoot, '.omd', 'install.json'))).toBe(false);
  });

  it('stops when the owned managed block was edited', async () => {
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    await writeFile(agentsPath, '# Mine\n', 'utf8');
    const first = await setup(workspace, { mergeAgents: true });
    await apply(first);
    const beforeDirty = await read(agentsPath);
    await writeFile(
      agentsPath,
      beforeDirty.replace('Keep runtime state', 'Keep user edits'),
      'utf8',
    );

    await expect(setup(workspace, { mergeAgents: true })).rejects.toMatchObject({
      code: 'conflict',
      reason: 'managed-block-modified',
    });
    expect(await read(agentsPath)).toContain('Keep user edits');
  });

  it('rejects duplicate, unbalanced, and unverified managed blocks', async () => {
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    await writeFile(
      agentsPath,
      `# Mine\n${MANAGED_BLOCK_START}\nuser\n${MANAGED_BLOCK_END}\n`,
      'utf8',
    );
    await expect(setup(workspace, { mergeAgents: true })).rejects.toMatchObject({
      code: 'conflict',
      reason: 'managed-block-modified',
    });

    await writeFile(
      agentsPath,
      `# Mine\n${MANAGED_BLOCK_START}\nuser\n${MANAGED_BLOCK_END}\n${MANAGED_BLOCK_START}\nagain\n${MANAGED_BLOCK_END}\n`,
      'utf8',
    );
    await expect(setup(workspace, { mergeAgents: true })).rejects.toMatchObject({
      code: 'conflict',
      reason: 'managed-block-malformed',
    });

    await writeFile(agentsPath, `# Mine\n${MANAGED_BLOCK_START}\nuser\n`, 'utf8');
    await expect(setup(workspace, { mergeAgents: true })).rejects.toMatchObject({
      code: 'conflict',
      reason: 'managed-block-malformed',
    });
  });

  it('updates an owned older block and keeps a second backup when timestamps collide', async () => {
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    await writeFile(agentsPath, '# Mine\n', 'utf8');
    const first = await setup(workspace, { version: '0.1.0', mergeAgents: true });
    const firstResult = await apply(first);

    const second = await setup(workspace, { version: '0.2.0', mergeAgents: true });
    expect(second.backupPath).toBeDefined();
    expect(second.backupPath).not.toBe(firstResult.backupPath);
    expect(second.nextAgents).toContain('Oh My Droid 0.2.0');
    await apply(second);

    const manifest = JSON.parse(await read(second.paths.manifestPath)) as {
      backups?: readonly string[];
    };
    expect(manifest.backups).toHaveLength(2);
    expect(await read(requirePath(firstResult.backupPath))).toBe('# Mine\n');
  });

  it('supports user scope without writing project files', async () => {
    const plan = await setup(workspace, { scope: 'user', mergeAgents: true });
    expect(plan.paths.agentsPath).toBe(path.join(workspace.homeDir, '.factory', 'AGENTS.md'));
    expect(plan.paths.settingsPath).toBe(path.join(workspace.homeDir, '.omd', 'settings.json'));
    await apply(plan);

    expect(await exists(plan.paths.agentsPath)).toBe(true);
    expect(await exists(plan.paths.settingsPath)).toBe(true);
    expect(await exists(path.join(workspace.projectRoot, 'AGENTS.md'))).toBe(false);
    expect(await exists(path.join(workspace.projectRoot, '.omd'))).toBe(false);
  });

  it('honors persisted merge policy and clear policy while keeping an owned block', async () => {
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    const first = await setup(workspace, { mergeAgents: true });
    await apply(first);
    const withBlock = await read(agentsPath);

    const disable = await setup(workspace, { mergeAgents: false });
    expect(disable.mergeAgents).toBe(false);
    await apply(disable);
    const disabledManifest = JSON.parse(await read(disable.paths.manifestPath)) as Record<
      string,
      unknown
    >;
    expect(disabledManifest['mergeAgents']).toBe(false);
    expect(await read(agentsPath)).toBe(withBlock);

    const inherited = await setup(workspace, {});
    expect(inherited.mergeAgents).toBe(false);
    expect(inherited.changed).toBe(false);

    const clear = await setup(workspace, { clearMergeAgentsPolicy: true });
    expect(clear.mergeAgents).toBeNull();
    expect(clear.changed).toBe(true);
    await apply(clear);
    expect(await read(agentsPath)).toBe(withBlock);
    const manifest = JSON.parse(await read(clear.paths.manifestPath)) as Record<string, unknown>;
    expect(manifest['mergeAgents']).toBeNull();

    const afterClear = await setup(workspace, {});
    expect(afterClear.mergeAgents).toBeNull();
    expect(afterClear.changed).toBe(false);
  });

  it('does not write anything for a preview and rejects a concurrent edit', async () => {
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    await writeFile(agentsPath, '# Mine\n', 'utf8');
    const plan = await setup(workspace, { mergeAgents: true });
    expect(await read(agentsPath)).toBe('# Mine\n');
    expect(await exists(plan.paths.settingsPath)).toBe(false);

    await writeFile(agentsPath, '# Changed after preview\n', 'utf8');
    await expect(apply(plan)).rejects.toMatchObject({
      code: 'conflict',
      reason: 'concurrent-change',
    });
    expect(await exists(plan.paths.settingsPath)).toBe(false);
  });

  it('rejects symlinked targets on platforms that support file symlinks', async () => {
    if (process.platform === 'win32') return;
    const agentsPath = path.join(workspace.projectRoot, 'AGENTS.md');
    const outside = path.join(workspace.root, 'outside.md');
    await writeFile(outside, '# Outside\n', 'utf8');
    await symlink(outside, agentsPath);

    await expect(setup(workspace, { mergeAgents: true })).rejects.toMatchObject({
      code: 'conflict',
      reason: 'agents-symlink',
    });
    expect(await read(outside)).toBe('# Outside\n');
  });

  it('rejects a directory at the AGENTS.md path and a missing root', async () => {
    await mkdir(path.join(workspace.projectRoot, 'AGENTS.md'));
    await expect(setup(workspace, { mergeAgents: true })).rejects.toMatchObject({
      code: 'conflict',
      reason: 'directory-target',
    });

    await expect(
      planSetup({
        scope: 'project',
        projectRoot: path.join(workspace.root, 'missing'),
        homeDir: workspace.homeDir,
        version: '0.1.0',
        fs,
      }),
    ).rejects.toMatchObject({ code: 'conflict', reason: 'root-missing' });
  });

  it('rejects invalid versions and conflicting policy flags before reading files', async () => {
    await expect(setup(workspace, { version: 'bad version' })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(
      setup(workspace, { mergeAgents: true, clearMergeAgentsPolicy: true }),
    ).rejects.toMatchObject({ code: 'invalid-input' });
  });
});
