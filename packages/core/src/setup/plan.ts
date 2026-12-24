import path from 'node:path';

import { DEFAULT_CONFIG, SCHEMA_VERSION, omdConfigSchema } from '../domain/index.js';
import { assertPathInside, realPathInside } from '../platform/paths.js';
import { canonicalJson, sha256Hex } from '../state/canonical.js';

import {
  appendManagedBlock,
  detectNewline,
  inspectManagedBlock,
  managedBlockHash,
  renderManagedBlock,
} from './managed-block.js';
import { NodeSetupFs } from './node-fs.js';
import { resolveSetupPaths } from './paths.js';
import {
  SetupError,
  setupManifestSchema,
  setupVersionSchema,
  type SetupAction,
  type SetupEntryKind,
  type SetupFs,
  type SetupManifest,
  type SetupPaths,
  type SetupPlan,
  type SetupResult,
  type SetupScope,
} from './types.js';

const MAX_SETUP_FILE_CHARS = 4 * 1024 * 1024;

export interface SetupOptions {
  readonly scope: SetupScope;
  readonly projectRoot: string;
  readonly homeDir: string;
  readonly version: string;
  /** Explicit choice; otherwise the persisted manifest policy is used. */
  readonly mergeAgents?: boolean;
  /** Forgets the persisted choice without removing an already-owned managed block. */
  readonly clearMergeAgentsPolicy?: boolean;
  readonly fs?: SetupFs;
  readonly now?: () => Date;
}

const readLimited = async (
  fs: SetupFs,
  target: string,
  reason: 'agents-unreadable' | 'settings-invalid' | 'manifest-invalid',
): Promise<string | undefined> => {
  let contents: string | undefined;
  try {
    contents = await fs.readFile(target);
  } catch {
    throw new SetupError('io', `${target}: read failed`, { path: target });
  }
  if (contents !== undefined && contents.length > MAX_SETUP_FILE_CHARS) {
    throw new SetupError('conflict', `${target}: file is larger than the setup limit`, {
      path: target,
      reason,
    });
  }
  return contents;
};

const hashOrUndefined = (contents: string | undefined): string | undefined =>
  contents === undefined ? undefined : sha256Hex(contents);

const lstatOrThrow = async (fs: SetupFs, target: string): Promise<SetupEntryKind | undefined> => {
  try {
    return await fs.lstat(target);
  } catch {
    throw new SetupError('io', `${target}: stat failed`, { path: target });
  }
};

const realpathOrThrow = async (fs: SetupFs, target: string): Promise<string> => {
  try {
    return await fs.realpath(target);
  } catch {
    throw new SetupError('io', `${target}: realpath failed`, { path: target });
  }
};

const assertRoot = async (fs: SetupFs, root: string): Promise<void> => {
  const entry = await lstatOrThrow(fs, root);
  if (entry === undefined) {
    throw new SetupError('conflict', `${root}: setup root does not exist`, {
      path: root,
      reason: 'root-missing',
    });
  }
  const resolved = entry === 'symlink' ? await realpathOrThrow(fs, root) : root;
  const resolvedEntry = entry === 'symlink' ? await lstatOrThrow(fs, resolved) : entry;
  if (resolvedEntry !== 'directory') {
    throw new SetupError('conflict', `${root}: setup root is not a directory`, {
      path: root,
      reason: 'directory-target',
    });
  }
};

const assertTarget = async (
  fs: SetupFs,
  target: string,
  reason: 'agents-symlink' | 'settings-symlink' | 'directory-target',
): Promise<SetupEntryKind | undefined> => {
  const entry = await lstatOrThrow(fs, target);
  if (entry === 'symlink') {
    throw new SetupError('conflict', `${target}: symbolic links are not supported for setup`, {
      path: target,
      reason,
    });
  }
  if (entry === 'directory') {
    throw new SetupError('conflict', `${target}: expected a file but found a directory`, {
      path: target,
      reason: 'directory-target',
    });
  }
  return entry;
};

const parseManifest = (
  manifestPath: string,
  raw: string | undefined,
  paths: SetupPaths,
): SetupManifest | undefined => {
  if (raw === undefined) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new SetupError('conflict', `${manifestPath}: install manifest is not valid JSON`, {
      path: manifestPath,
      reason: 'manifest-invalid',
    });
  }
  const result = setupManifestSchema.safeParse(parsed);
  if (!result.success) {
    throw new SetupError('conflict', `${manifestPath}: install manifest is invalid`, {
      path: manifestPath,
      reason: 'manifest-invalid',
    });
  }
  const manifest = result.data;
  if (manifest.scope !== paths.scope) {
    throw new SetupError('conflict', `${manifestPath}: install manifest belongs to another scope`, {
      path: manifestPath,
      reason: 'manifest-scope-mismatch',
    });
  }
  if (manifest.agents !== null && manifest.agents.path !== paths.agentsPath) {
    throw new SetupError(
      'conflict',
      `${manifestPath}: install manifest owns a different AGENTS.md path`,
      { path: manifestPath, reason: 'manifest-path-mismatch' },
    );
  }
  if (manifest.settings.path !== paths.settingsPath) {
    throw new SetupError(
      'conflict',
      `${manifestPath}: install manifest owns a different settings path`,
      { path: manifestPath, reason: 'manifest-path-mismatch' },
    );
  }
  return manifest;
};

export const loadSetupManifest = async (
  fs: SetupFs,
  paths: SetupPaths,
): Promise<SetupManifest | undefined> => {
  const raw = await readLimited(fs, paths.manifestPath, 'manifest-invalid');
  return parseManifest(paths.manifestPath, raw, paths);
};

const assertValidSettings = (settingsPath: string, raw: string): void => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new SetupError('conflict', `${settingsPath}: settings are not valid JSON`, {
      path: settingsPath,
      reason: 'settings-invalid',
    });
  }
  if (!omdConfigSchema.safeParse(parsed).success) {
    throw new SetupError('conflict', `${settingsPath}: settings do not match the OMD schema`, {
      path: settingsPath,
      reason: 'settings-invalid',
    });
  }
};

const formatStamp = (now: Date): string => {
  if (Number.isNaN(now.getTime())) {
    throw new SetupError('invalid-input', 'setup clock returned an invalid date');
  }
  return now.toISOString().replace(/[-:.]/g, '');
};

const chooseBackupPath = async (
  fs: SetupFs,
  backupsDir: string,
  agentsPath: string,
  now: Date,
): Promise<string> => {
  const base = `${path.basename(agentsPath)}.${formatStamp(now)}.bak`;
  for (let index = 0; index < 1000; index += 1) {
    const candidate = path.join(
      backupsDir,
      index === 0 ? base : `${base.slice(0, -4)}-${String(index)}.bak`,
    );
    if ((await lstatOrThrow(fs, candidate)) === undefined) return candidate;
  }
  throw new SetupError('io', `${backupsDir}: cannot allocate a unique backup file`, {
    path: backupsDir,
  });
};

interface AgentsLayout {
  readonly createdFile: boolean;
  readonly separatorBefore: 0 | 1 | 2;
  readonly newline: '\n' | '\r\n';
}

interface AgentsOutcome {
  readonly nextContents: string | undefined;
  readonly action: SetupAction;
  readonly blockHash: string | undefined;
  readonly layout: AgentsLayout | undefined;
  readonly backupPath: string | undefined;
}

const planAgents = async (
  fs: SetupFs,
  paths: SetupPaths,
  existing: string | undefined,
  manifest: SetupManifest | undefined,
  mergeEnabled: boolean,
  version: string,
  now: Date,
): Promise<AgentsOutcome> => {
  const newline = detectNewline(existing ?? '');
  const renderedBlock = renderManagedBlock(version, newline);
  const renderedHash = managedBlockHash(renderedBlock);
  const ownedHash = manifest?.agents?.blockHash;
  const ownedLayout: AgentsLayout | undefined =
    manifest?.agents === null || manifest?.agents === undefined
      ? undefined
      : {
          createdFile: manifest.agents.createdFile,
          separatorBefore: manifest.agents.separatorBefore,
          newline: manifest.agents.newline,
        };

  const preserve = (
    summary: string,
    blockHash: string | undefined,
    layout: AgentsLayout | undefined = ownedLayout,
  ): AgentsOutcome => ({
    nextContents: undefined,
    action: { kind: 'preserve-agents', path: paths.agentsPath, summary },
    blockHash,
    layout,
    backupPath: undefined,
  });

  if (!mergeEnabled && ownedHash === undefined) {
    return preserve(
      existing === undefined
        ? 'no AGENTS.md; managed block merge is disabled'
        : 'existing AGENTS.md left unchanged; managed block merge is disabled',
      undefined,
    );
  }

  if (existing === undefined) {
    if (ownedHash !== undefined) {
      throw new SetupError('conflict', `${paths.agentsPath}: managed block is missing`, {
        path: paths.agentsPath,
        reason: 'managed-block-missing',
      });
    }
    if (!mergeEnabled) return preserve('no AGENTS.md; managed block merge is disabled', undefined);
    return {
      nextContents: `${renderedBlock}${newline}`,
      action: {
        kind: 'append-agents-block',
        path: paths.agentsPath,
        summary: 'create AGENTS.md with the Oh My Droid managed block',
      },
      blockHash: renderedHash,
      layout: { createdFile: true, separatorBefore: 0, newline },
      backupPath: undefined,
    };
  }

  if (!mergeEnabled && ownedHash === undefined) {
    return preserve(
      'existing AGENTS.md left unchanged; managed block merge is disabled',
      undefined,
    );
  }

  const inspection = inspectManagedBlock(existing);
  if (inspection.status === 'absent') {
    if (ownedHash !== undefined) {
      throw new SetupError('conflict', `${paths.agentsPath}: managed block is missing`, {
        path: paths.agentsPath,
        reason: 'managed-block-missing',
      });
    }
    if (!mergeEnabled) {
      return preserve(
        'existing AGENTS.md left unchanged; managed block merge is disabled',
        undefined,
      );
    }
    const backupPath = await chooseBackupPath(fs, paths.backupsDir, paths.agentsPath, now);
    const separatorBefore: 0 | 1 | 2 = existing.endsWith(`${newline}${newline}`)
      ? 0
      : existing.endsWith(newline)
        ? 1
        : 2;
    return {
      nextContents: appendManagedBlock(existing, renderedBlock),
      action: {
        kind: 'append-agents-block',
        path: paths.agentsPath,
        summary: 'append the Oh My Droid managed block to the existing AGENTS.md',
        backupPath,
      },
      blockHash: renderedHash,
      layout: { createdFile: false, separatorBefore, newline },
      backupPath,
    };
  }

  const { span } = inspection;
  const currentHash = managedBlockHash(span.block);
  if (ownedHash !== undefined && currentHash !== ownedHash) {
    throw new SetupError(
      'conflict',
      `${paths.agentsPath}: the Oh My Droid managed block was edited outside setup`,
      { path: paths.agentsPath, reason: 'managed-block-modified' },
    );
  }
  if (ownedHash === undefined && currentHash !== renderedHash) {
    throw new SetupError(
      'conflict',
      `${paths.agentsPath}: managed block ownership cannot be verified`,
      { path: paths.agentsPath, reason: 'managed-block-modified' },
    );
  }
  if (!mergeEnabled || currentHash === renderedHash) {
    return preserve(
      'existing Oh My Droid managed block is current',
      currentHash,
      ownedLayout ?? { createdFile: false, separatorBefore: 0, newline },
    );
  }

  const backupPath = await chooseBackupPath(fs, paths.backupsDir, paths.agentsPath, now);
  return {
    nextContents: `${span.before}${renderedBlock}${span.after}`,
    action: {
      kind: 'update-agents-block',
      path: paths.agentsPath,
      summary: 'replace the owned Oh My Droid managed block with the current version',
      backupPath,
    },
    blockHash: renderedHash,
    layout: ownedLayout ?? { createdFile: false, separatorBefore: 0, newline },
    backupPath,
  };
};

const nextManifest = (
  manifest: SetupManifest | undefined,
  paths: SetupPaths,
  version: string,
  mergeAgents: boolean | null,
  agents: {
    readonly path: string;
    readonly blockHash: string;
    readonly createdFile: boolean;
    readonly separatorBefore: 0 | 1 | 2;
    readonly newline: '\n' | '\r\n';
  } | null,
  settings: {
    readonly path: string;
    readonly created: boolean;
    readonly createdHash: string | null;
    readonly hash: string;
  },
  backups: readonly string[],
): SetupManifest => ({
  schemaVersion: SCHEMA_VERSION,
  scope: paths.scope,
  pluginVersion: version,
  mergeAgents,
  agents,
  settings,
  backups: backups.slice(-50),
});

const manifestDiffers = (current: SetupManifest | undefined, next: SetupManifest): boolean =>
  current === undefined || canonicalJson(current) !== canonicalJson(next);

export const planSetup = async (options: SetupOptions): Promise<SetupPlan> => {
  const version = setupVersionSchema.safeParse(options.version);
  if (!version.success) {
    throw new SetupError('invalid-input', 'setup version must be a short identifier');
  }
  if (options.clearMergeAgentsPolicy === true && options.mergeAgents !== undefined) {
    throw new SetupError(
      'invalid-input',
      'clearMergeAgentsPolicy cannot be combined with an explicit mergeAgents choice',
    );
  }

  const fs = options.fs ?? new NodeSetupFs();
  const paths = resolveSetupPaths(options);
  await assertRoot(fs, paths.root);
  await assertTarget(fs, paths.agentsPath, 'agents-symlink');
  await assertTarget(fs, paths.settingsPath, 'settings-symlink');
  await assertTarget(fs, paths.manifestPath, 'directory-target');

  const [agentsRaw, settingsRaw, manifestRaw] = await Promise.all([
    readLimited(fs, paths.agentsPath, 'agents-unreadable'),
    readLimited(fs, paths.settingsPath, 'settings-invalid'),
    readLimited(fs, paths.manifestPath, 'manifest-invalid'),
  ]);
  const manifest = parseManifest(paths.manifestPath, manifestRaw, paths);

  let nextSettings: string | undefined;
  let settingsCreated: boolean;
  let settingsCreatedHash: string | null;
  let settingsHash: string;
  if (settingsRaw === undefined) {
    nextSettings = `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`;
    settingsCreated = true;
    settingsHash = sha256Hex(nextSettings);
    settingsCreatedHash = settingsHash;
  } else {
    assertValidSettings(paths.settingsPath, settingsRaw);
    settingsCreated = manifest?.settings.created ?? false;
    settingsCreatedHash = settingsCreated ? (manifest?.settings.createdHash ?? null) : null;
    settingsHash = sha256Hex(settingsRaw);
  }

  const mergeAgents =
    options.clearMergeAgentsPolicy === true
      ? null
      : (options.mergeAgents ?? manifest?.mergeAgents ?? null);
  const mergeEnabled = mergeAgents === true;
  const now = (options.now ?? (() => new Date()))();
  const agents = await planAgents(fs, paths, agentsRaw, manifest, mergeEnabled, version.data, now);

  const actions: SetupAction[] = [agents.action];
  if (nextSettings !== undefined) {
    actions.push({
      kind: 'create-settings',
      path: paths.settingsPath,
      summary: 'create .omd/settings.json with documented defaults',
    });
  } else {
    actions.push({
      kind: 'preserve-settings',
      path: paths.settingsPath,
      summary: 'existing OMD settings are valid and will be preserved',
    });
  }

  const backups =
    agents.backupPath === undefined
      ? (manifest?.backups ?? [])
      : [...(manifest?.backups ?? []), agents.backupPath];
  const manifestNext = nextManifest(
    manifest,
    paths,
    version.data,
    mergeAgents,
    agents.blockHash === undefined || agents.layout === undefined
      ? null
      : {
          path: paths.agentsPath,
          blockHash: agents.blockHash,
          createdFile: agents.layout.createdFile,
          separatorBefore: agents.layout.separatorBefore,
          newline: agents.layout.newline,
        },
    {
      path: paths.settingsPath,
      created: settingsCreated,
      createdHash: settingsCreatedHash,
      hash: settingsHash,
    },
    backups,
  );
  const manifestChanged = manifestDiffers(manifest, manifestNext);
  if (manifestChanged) {
    actions.push({
      kind: 'write-manifest',
      path: paths.manifestPath,
      summary: 'record owned files, managed block hash, and merge policy',
    });
  }
  if (options.clearMergeAgentsPolicy === true && manifest?.mergeAgents !== null) {
    actions.push({
      kind: 'clear-merge-policy',
      path: paths.manifestPath,
      summary: 'forget the persisted AGENTS.md merge choice',
    });
  }

  const changed =
    agents.nextContents !== undefined || nextSettings !== undefined || manifestChanged;
  return {
    scope: paths.scope,
    root: paths.root,
    pluginVersion: version.data,
    mergeAgents,
    paths,
    actions,
    changed,
    nextAgents: agents.nextContents,
    nextSettings,
    nextManifest: manifestNext,
    backupPath: agents.backupPath,
    expected: {
      agentsHash: hashOrUndefined(agentsRaw),
      settingsHash: hashOrUndefined(settingsRaw),
      manifestHash: hashOrUndefined(manifestRaw),
    },
  };
};

const uniqueDirectories = (targets: readonly string[]): readonly string[] => [
  ...new Set(targets.map((target) => path.dirname(target))),
];

export const assertSafeExistingAncestor = async (
  fs: SetupFs,
  root: string,
  directory: string,
): Promise<void> => {
  const realRoot = await realpathOrThrow(fs, root);
  let current = directory;
  for (let depth = 0; depth < 64; depth += 1) {
    assertPathInside(root, current);
    const entry = await lstatOrThrow(fs, current);
    if (entry !== undefined) {
      if (entry === 'symlink') {
        const resolved = await realpathOrThrow(fs, current);
        try {
          assertPathInside(realRoot, resolved);
        } catch {
          throw new SetupError('conflict', `${current}: setup path escapes the scope root`, {
            path: current,
            reason: 'unsafe-path',
          });
        }
      } else if (entry !== 'directory') {
        throw new SetupError('conflict', `${current}: setup path ancestor is not a directory`, {
          path: current,
          reason: 'directory-target',
        });
      }
      return;
    }
    if (current === root) return;
    const parent = path.dirname(current);
    if (parent === current) return;
    current = parent;
  }
  throw new SetupError('conflict', `${directory}: setup path is too deep to validate`, {
    path: directory,
    reason: 'unsafe-path',
  });
};

export const safeWriteTarget = async (
  fs: SetupFs,
  root: string,
  target: string,
): Promise<string> => {
  const realRoot = await realpathOrThrow(fs, root);
  const parent = await realPathInside(root, path.dirname(target), fs);
  const resolved = path.join(parent, path.basename(target));
  assertPathInside(realRoot, resolved);
  const entry = await lstatOrThrow(fs, resolved);
  if (entry === 'symlink') {
    throw new SetupError('conflict', `${resolved}: symbolic links are not supported`, {
      path: resolved,
      reason: 'unsafe-path',
    });
  }
  if (entry === 'directory') {
    throw new SetupError('conflict', `${resolved}: expected a file but found a directory`, {
      path: resolved,
      reason: 'directory-target',
    });
  }
  return resolved;
};

const assertPlanStillCurrent = async (fs: SetupFs, plan: SetupPlan): Promise<void> => {
  const [agentsRaw, settingsRaw, manifestRaw] = await Promise.all([
    readLimited(fs, plan.paths.agentsPath, 'agents-unreadable'),
    readLimited(fs, plan.paths.settingsPath, 'settings-invalid'),
    readLimited(fs, plan.paths.manifestPath, 'manifest-invalid'),
  ]);
  const actual = {
    agentsHash: hashOrUndefined(agentsRaw),
    settingsHash: hashOrUndefined(settingsRaw),
    manifestHash: hashOrUndefined(manifestRaw),
  };
  if (
    actual.agentsHash !== plan.expected.agentsHash ||
    actual.settingsHash !== plan.expected.settingsHash ||
    actual.manifestHash !== plan.expected.manifestHash
  ) {
    throw new SetupError(
      'conflict',
      'setup files changed after preview; run setup again and review the new plan',
      { reason: 'concurrent-change' },
    );
  }
};

const writeSetupFile = async (fs: SetupFs, target: string, contents: string): Promise<void> => {
  try {
    await fs.writeFileAtomic(target, contents);
  } catch {
    throw new SetupError('io', `${target}: write failed`, { path: target });
  }
};

const readAtExpectedHash = async (
  fs: SetupFs,
  target: string,
  expectedHash: string | undefined,
  reason: 'agents-unreadable' | 'settings-invalid' | 'manifest-invalid',
): Promise<string | undefined> => {
  const contents = await readLimited(fs, target, reason);
  if (hashOrUndefined(contents) !== expectedHash) {
    throw new SetupError(
      'conflict',
      'setup files changed after preview; run setup again and review the new plan',
      { path: target, reason: 'concurrent-change' },
    );
  }
  return contents;
};

/**
 * Applies a previously reviewed plan. Every target is re-read first, so a concurrent edit or a
 * symlink swap cannot make setup overwrite content the operator did not preview.
 */
export const applySetup = async (
  plan: SetupPlan,
  options: { readonly fs?: SetupFs } = {},
): Promise<SetupResult> => {
  const fs = options.fs ?? new NodeSetupFs();
  await assertPlanStillCurrent(fs, plan);

  if (!plan.changed) {
    return {
      changed: false,
      actions: plan.actions,
      agentsPath: plan.paths.agentsPath,
      settingsPath: plan.paths.settingsPath,
      manifestPath: plan.paths.manifestPath,
      backupPath: undefined,
    };
  }

  const backup = plan.backupPath;
  const targets = [plan.paths.agentsPath, plan.paths.settingsPath, plan.paths.manifestPath];
  if (backup !== undefined) targets.push(backup);
  for (const directory of uniqueDirectories(targets)) {
    await assertSafeExistingAncestor(fs, plan.paths.root, directory);
    try {
      await fs.mkdir(directory);
    } catch {
      throw new SetupError('io', `${directory}: cannot create setup directory`, {
        path: directory,
      });
    }
  }

  const safe = new Map<string, string>();
  for (const target of targets) {
    safe.set(target, await safeWriteTarget(fs, plan.paths.root, target));
  }

  const agentsTarget = safe.get(plan.paths.agentsPath);
  const settingsTarget = safe.get(plan.paths.settingsPath);
  const manifestTarget = safe.get(plan.paths.manifestPath);
  if (agentsTarget === undefined || settingsTarget === undefined || manifestTarget === undefined) {
    throw new SetupError('io', 'setup target resolution failed');
  }

  // Re-check after directory creation so a concurrent writer that raced the mkdir is caught
  // before any backup or content write starts.
  await assertPlanStillCurrent(fs, plan);

  if (backup !== undefined) {
    const backupTarget = safe.get(backup);
    if (backupTarget === undefined) throw new SetupError('io', 'backup target resolution failed');
    if ((await lstatOrThrow(fs, backupTarget)) !== undefined) {
      throw new SetupError('conflict', `${backupTarget}: backup file already exists`, {
        path: backupTarget,
        reason: 'concurrent-change',
      });
    }
    const original = await readAtExpectedHash(
      fs,
      plan.paths.agentsPath,
      plan.expected.agentsHash,
      'agents-unreadable',
    );
    if (original === undefined) {
      throw new SetupError('conflict', `${plan.paths.agentsPath}: file disappeared before backup`, {
        path: plan.paths.agentsPath,
        reason: 'concurrent-change',
      });
    }
    await writeSetupFile(fs, backupTarget, original);
  }
  if (plan.nextSettings !== undefined) {
    await readAtExpectedHash(
      fs,
      plan.paths.settingsPath,
      plan.expected.settingsHash,
      'settings-invalid',
    );
    await writeSetupFile(fs, settingsTarget, plan.nextSettings);
  }
  if (plan.nextAgents !== undefined) {
    await readAtExpectedHash(
      fs,
      plan.paths.agentsPath,
      plan.expected.agentsHash,
      'agents-unreadable',
    );
    await writeSetupFile(fs, agentsTarget, plan.nextAgents);
  }
  await readAtExpectedHash(
    fs,
    plan.paths.manifestPath,
    plan.expected.manifestHash,
    'manifest-invalid',
  );
  await writeSetupFile(fs, manifestTarget, `${JSON.stringify(plan.nextManifest, null, 2)}\n`);

  return {
    changed: plan.changed,
    actions: plan.actions,
    agentsPath: plan.paths.agentsPath,
    settingsPath: plan.paths.settingsPath,
    manifestPath: plan.paths.manifestPath,
    backupPath: plan.backupPath,
  };
};
