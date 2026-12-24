import { SetupError } from './types.js';
import type { SetupManifest, SetupPaths, SetupPlan, SetupResult } from './types.js';
import { applySetup, loadSetupManifest, planSetup } from './plan.js';
import { resolveSetupPaths } from './paths.js';
import { NodeSetupFs } from './node-fs.js';
import { sha256Hex } from '../state/canonical.js';
import { inspectManagedBlock, managedBlockHash } from './managed-block.js';
import {
  createSetupTransaction,
  removeSetupFile,
  writeSetupSnapshotFile,
  type ExpectedSnapshotContents,
} from './transaction.js';

export interface MaintenanceOptions {
  readonly scope: 'project' | 'user';
  readonly projectRoot: string;
  readonly homeDir: string;
  readonly fs?: import('./types.js').SetupFs;
  readonly now?: () => Date;
}

export interface UpdateOptions extends MaintenanceOptions {
  readonly targetVersion: string;
  /** Refuse unless the currently recorded version is exactly this id. */
  readonly expectedVersion?: string;
  /** Semver downgrades are refused by default. */
  readonly allowDowngrade?: boolean;
}

export type UpdateKind = 'upgrade' | 'downgrade' | 'reinstall';

export interface UpdatePlan {
  readonly paths: SetupPaths;
  readonly currentVersion: string;
  readonly targetVersion: string;
  readonly kind: UpdateKind;
  readonly setup: SetupPlan;
  readonly changed: boolean;
}

export interface UpdateResult {
  readonly changed: boolean;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly kind: UpdateKind;
  readonly setup: SetupResult;
  readonly transactionDirectory: string | undefined;
}

export type UninstallOptions = MaintenanceOptions;

export interface UninstallPlan {
  readonly paths: SetupPaths;
  readonly manifest: SetupManifest | undefined;
  readonly actions: readonly import('./types.js').SetupAction[];
  readonly changed: boolean;
  readonly nextAgents: string | undefined;
  readonly removeAgentsFile: boolean;
  readonly removeSettings: boolean;
  readonly removeManifest: boolean;
  readonly expected: {
    readonly agentsHash: string | undefined;
    readonly settingsHash: string | undefined;
    readonly manifestHash: string | undefined;
  };
}

export interface UninstallResult {
  readonly changed: boolean;
  readonly actions: readonly import('./types.js').SetupAction[];
  readonly removedAgentsBlock: boolean;
  readonly removedAgentsFile: boolean;
  readonly removedSettings: boolean;
  readonly removedManifest: boolean;
  readonly transactionDirectory: string | undefined;
}

const hash = (contents: string | undefined): string | undefined =>
  contents === undefined ? undefined : sha256Hex(contents);

const readRaw = async (
  fs: import('./types.js').SetupFs,
  target: string,
): Promise<string | undefined> => {
  try {
    return await fs.readFile(target);
  } catch {
    throw new SetupError('io', `${target}: read failed`, { path: target });
  }
};

const statTarget = async (fs: import('./types.js').SetupFs, target: string): Promise<void> => {
  const kind = await fs.lstat(target);
  if (kind === 'symlink') {
    throw new SetupError('conflict', `${target}: symbolic links are not supported`, {
      path: target,
      reason: 'unsafe-path',
    });
  }
  if (kind === 'directory') {
    throw new SetupError('conflict', `${target}: expected a file but found a directory`, {
      path: target,
      reason: 'directory-target',
    });
  }
};

const parseSemver = (
  value: string,
): { major: number; minor: number; patch: number } | undefined => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value);
  if (match === null) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isSafeInteger)) return undefined;
  return { major, minor, patch };
};

const compareSemver = (
  left: { major: number; minor: number; patch: number },
  right: { major: number; minor: number; patch: number },
): number => left.major - right.major || left.minor - right.minor || left.patch - right.patch;

const assertVersion = (value: string, label: string): void => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(value)) {
    throw new SetupError('invalid-input', `${label} must be a short version identifier`);
  }
};

const wrapRolledBack = (error: unknown): SetupError => {
  if (error instanceof SetupError) {
    const message = `${error.message}; update was rolled back to the pre-update snapshot`;
    if (error.reason === undefined) {
      return error.path === undefined
        ? new SetupError(error.code, message)
        : new SetupError(error.code, message, { path: error.path });
    }
    return error.path === undefined
      ? new SetupError(error.code, message, { reason: error.reason })
      : new SetupError(error.code, message, { reason: error.reason, path: error.path });
  }
  return new SetupError('io', 'update failed; update was rolled back to the pre-update snapshot');
};

const readAtExpected = async (
  fs: import('./types.js').SetupFs,
  target: string,
  expectedHash: string | undefined,
): Promise<string | undefined> => {
  const raw = await readRaw(fs, target);
  if (hash(raw) !== expectedHash) {
    throw new SetupError(
      'conflict',
      'setup files changed after preview; run setup again and review the new plan',
      { path: target, reason: 'concurrent-change' },
    );
  }
  return raw;
};

export const planUpdate = async (options: UpdateOptions): Promise<UpdatePlan> => {
  assertVersion(options.targetVersion, 'targetVersion');
  if (options.expectedVersion !== undefined) {
    assertVersion(options.expectedVersion, 'expectedVersion');
  }

  const fs = options.fs ?? new NodeSetupFs();
  const paths = resolveSetupPaths(options);
  const manifestRaw = await readRaw(fs, paths.manifestPath);
  const manifest = await loadSetupManifest(fs, paths);
  if (manifest === undefined) {
    throw new SetupError(
      'conflict',
      `${paths.manifestPath}: no owned install manifest; refusing to update unknown files`,
      { path: paths.manifestPath, reason: 'manifest-missing' },
    );
  }
  if (options.expectedVersion !== undefined && manifest.pluginVersion !== options.expectedVersion) {
    throw new SetupError(
      'conflict',
      `${paths.manifestPath}: recorded version is ${manifest.pluginVersion}, expected ${options.expectedVersion}`,
      { path: paths.manifestPath, reason: 'version-mismatch' },
    );
  }

  const from = parseSemver(manifest.pluginVersion);
  const to = parseSemver(options.targetVersion);
  const comparison = from === undefined || to === undefined ? undefined : compareSemver(to, from);
  if (comparison !== undefined && comparison < 0 && options.allowDowngrade !== true) {
    throw new SetupError(
      'conflict',
      `${paths.manifestPath}: refusing to downgrade from ${manifest.pluginVersion} to ${options.targetVersion}`,
      { path: paths.manifestPath, reason: 'unsupported-downgrade' },
    );
  }

  const setup = await planSetup({
    scope: options.scope,
    projectRoot: options.projectRoot,
    homeDir: options.homeDir,
    version: options.targetVersion,
    ...(options.fs === undefined ? {} : { fs: options.fs }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  if (setup.expected.manifestHash !== hash(manifestRaw)) {
    throw new SetupError(
      'conflict',
      `${paths.manifestPath}: install manifest changed while planning the update`,
      { path: paths.manifestPath, reason: 'concurrent-change' },
    );
  }

  const kind: UpdateKind =
    comparison !== undefined && comparison < 0
      ? 'downgrade'
      : manifest.pluginVersion === options.targetVersion
        ? 'reinstall'
        : 'upgrade';
  return {
    paths,
    currentVersion: manifest.pluginVersion,
    targetVersion: options.targetVersion,
    kind,
    setup,
    changed: setup.changed,
  };
};

export const applyUpdate = async (
  plan: UpdatePlan,
  options: { readonly fs?: import('./types.js').SetupFs; readonly now?: () => Date } = {},
): Promise<UpdateResult> => {
  const fs = options.fs ?? new NodeSetupFs();
  if (!plan.changed) {
    const result = await applySetup(plan.setup, { fs });
    return {
      changed: false,
      fromVersion: plan.currentVersion,
      toVersion: plan.targetVersion,
      kind: plan.kind,
      setup: result,
      transactionDirectory: undefined,
    };
  }

  const now = (options.now ?? (() => new Date()))();
  const transaction = await createSetupTransaction(fs, plan.setup.paths, now, 'update');
  const expected: ExpectedSnapshotContents = {
    ...(plan.setup.nextAgents === undefined ? {} : { 'AGENTS.md': plan.setup.nextAgents }),
    ...(plan.setup.nextSettings === undefined ? {} : { 'settings.json': plan.setup.nextSettings }),
    'install.json': `${JSON.stringify(plan.setup.nextManifest, null, 2)}\n`,
  };

  let result: SetupResult;
  try {
    result = await applySetup(plan.setup, { fs });
  } catch (error) {
    await transaction.restore(expected);
    throw wrapRolledBack(error);
  }
  await transaction.commit();
  return {
    changed: true,
    fromVersion: plan.currentVersion,
    toVersion: plan.targetVersion,
    kind: plan.kind,
    setup: result,
    transactionDirectory: transaction.directory,
  };
};

export const planUninstall = async (options: UninstallOptions): Promise<UninstallPlan> => {
  const fs = options.fs ?? new NodeSetupFs();
  const paths = resolveSetupPaths(options);
  const manifestRaw = await readRaw(fs, paths.manifestPath);
  const manifest = await loadSetupManifest(fs, paths);
  if (manifest === undefined) {
    return {
      paths,
      manifest: undefined,
      actions: [
        {
          kind: 'preserve-agents',
          path: paths.agentsPath,
          summary: 'no owned install manifest; nothing to uninstall',
        },
      ],
      changed: false,
      nextAgents: undefined,
      removeAgentsFile: false,
      removeSettings: false,
      removeManifest: false,
      expected: {
        agentsHash: undefined,
        settingsHash: undefined,
        manifestHash: undefined,
      },
    };
  }

  await statTarget(fs, paths.agentsPath);
  await statTarget(fs, paths.settingsPath);
  const [agentsRaw, settingsRaw] = await Promise.all([
    readRaw(fs, paths.agentsPath),
    readRaw(fs, paths.settingsPath),
  ]);

  let nextAgents: string | undefined;
  let removeAgentsFile = false;
  if (manifest.agents !== null && agentsRaw !== undefined) {
    const inspection = inspectManagedBlock(agentsRaw);
    if (inspection.status === 'present') {
      if (managedBlockHash(inspection.span.block) !== manifest.agents.blockHash) {
        throw new SetupError(
          'conflict',
          `${paths.agentsPath}: the Oh My Droid managed block was edited outside setup`,
          { path: paths.agentsPath, reason: 'managed-block-modified' },
        );
      }
      let before = inspection.span.before;
      let after = inspection.span.after;
      const { newline, separatorBefore } = manifest.agents;
      const separator = newline.repeat(separatorBefore);
      if (separatorBefore > 0 && before.endsWith(separator)) {
        before = before.slice(0, -separator.length);
      }
      if (after === newline) after = '';
      const remaining = `${before}${after}`;
      if (manifest.agents.createdFile && remaining === '') {
        removeAgentsFile = true;
      } else {
        nextAgents = remaining;
      }
    }
  }

  const removeSettings =
    manifest.settings.created &&
    settingsRaw !== undefined &&
    sha256Hex(settingsRaw) === manifest.settings.createdHash;
  const actions: import('./types.js').SetupAction[] = [
    removeAgentsFile
      ? {
          kind: 'remove-agents-file',
          path: paths.agentsPath,
          summary: 'remove the AGENTS.md file created by setup',
        }
      : nextAgents === undefined
        ? {
            kind: 'preserve-agents',
            path: paths.agentsPath,
            summary: 'no owned managed block to remove',
          }
        : {
            kind: 'remove-agents-block',
            path: paths.agentsPath,
            summary: 'remove only the owned Oh My Droid managed block',
          },
    removeSettings
      ? {
          kind: 'remove-settings',
          path: paths.settingsPath,
          summary: 'remove the pristine settings file created by setup',
        }
      : {
          kind: 'preserve-settings',
          path: paths.settingsPath,
          summary: 'settings are user-owned or modified; preserve them',
        },
    {
      kind: 'remove-manifest',
      path: paths.manifestPath,
      summary: 'remove the install ownership manifest',
    },
  ];

  return {
    paths,
    manifest,
    actions,
    changed: true,
    nextAgents,
    removeAgentsFile,
    removeSettings,
    removeManifest: true,
    expected: {
      agentsHash: hash(agentsRaw),
      settingsHash: hash(settingsRaw),
      manifestHash: hash(manifestRaw),
    },
  };
};

export const applyUninstall = async (
  plan: UninstallPlan,
  options: { readonly fs?: import('./types.js').SetupFs; readonly now?: () => Date } = {},
): Promise<UninstallResult> => {
  const fs = options.fs ?? new NodeSetupFs();
  if (plan.manifest === undefined || !plan.changed) {
    return {
      changed: false,
      actions: plan.actions,
      removedAgentsBlock: false,
      removedAgentsFile: false,
      removedSettings: false,
      removedManifest: false,
      transactionDirectory: undefined,
    };
  }

  await readAtExpected(fs, plan.paths.agentsPath, plan.expected.agentsHash);
  await readAtExpected(fs, plan.paths.settingsPath, plan.expected.settingsHash);
  await readAtExpected(fs, plan.paths.manifestPath, plan.expected.manifestHash);

  const transaction = await createSetupTransaction(
    fs,
    plan.paths,
    (options.now ?? (() => new Date()))(),
    'uninstall',
  );
  const expected: ExpectedSnapshotContents = {
    ...(plan.removeAgentsFile
      ? { 'AGENTS.md': null }
      : plan.nextAgents === undefined
        ? {}
        : { 'AGENTS.md': plan.nextAgents }),
    ...(plan.removeSettings ? { 'settings.json': null } : {}),
    ...(plan.removeManifest ? { 'install.json': null } : {}),
  };

  try {
    if (plan.removeAgentsFile) {
      await removeSetupFile(fs, plan.paths.root, plan.paths.agentsPath);
    } else if (plan.nextAgents !== undefined) {
      await writeSetupSnapshotFile(fs, plan.paths.root, plan.paths.agentsPath, plan.nextAgents);
    }
    if (plan.removeSettings) {
      await removeSetupFile(fs, plan.paths.root, plan.paths.settingsPath);
    }
    if (plan.removeManifest) {
      await removeSetupFile(fs, plan.paths.root, plan.paths.manifestPath);
    }
  } catch (error) {
    await transaction.restore(expected);
    throw wrapRolledBack(error);
  }
  await transaction.commit();
  return {
    changed: true,
    actions: plan.actions,
    removedAgentsBlock: plan.nextAgents !== undefined,
    removedAgentsFile: plan.removeAgentsFile,
    removedSettings: plan.removeSettings,
    removedManifest: plan.removeManifest,
    transactionDirectory: transaction.directory,
  };
};

export const updateSetup = async (
  options: UpdateOptions,
  applyOptions: { readonly fs?: import('./types.js').SetupFs; readonly now?: () => Date } = {},
): Promise<UpdateResult> => applyUpdate(await planUpdate(options), applyOptions);

export const uninstallSetup = async (
  options: UninstallOptions,
  applyOptions: { readonly fs?: import('./types.js').SetupFs; readonly now?: () => Date } = {},
): Promise<UninstallResult> => applyUninstall(await planUninstall(options), applyOptions);
