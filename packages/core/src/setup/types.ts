import { z } from 'zod';

import { SCHEMA_VERSION, absolutePathSchema, sha256Schema } from '../domain/index.js';

export const SETUP_SCOPES = ['project', 'user'] as const;
export const setupScopeSchema = z.enum(SETUP_SCOPES);
export type SetupScope = z.infer<typeof setupScopeSchema>;

export const SETUP_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
export const setupVersionSchema = z.string().regex(SETUP_VERSION_PATTERN, 'expected a version id');

export type SetupEntryKind = 'file' | 'directory' | 'symlink' | 'other';

/** Filesystem surface used by setup planning and application; all paths are absolute. */
export interface SetupFs {
  readFile(path: string): Promise<string | undefined>;
  writeFileAtomic(path: string, contents: string): Promise<void>;
  /** Removes a file if present; a missing file is not an error. */
  removeFile(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  lstat(path: string): Promise<SetupEntryKind | undefined>;
  realpath(path: string): Promise<string>;
}

export interface SetupPaths {
  readonly scope: SetupScope;
  readonly root: string;
  readonly agentsPath: string;
  readonly settingsPath: string;
  readonly manifestPath: string;
  readonly backupsDir: string;
}

export const setupManifestSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  scope: setupScopeSchema,
  pluginVersion: setupVersionSchema,
  /** Persisted `--merge-agents` choice; null means no policy has been chosen. */
  mergeAgents: z.boolean().nullable(),
  agents: z
    .strictObject({
      path: absolutePathSchema,
      blockHash: sha256Schema,
      /** True when setup created AGENTS.md and may remove it if only the block remains. */
      createdFile: z.boolean(),
      /** Newline sequences setup inserted before the block: zero, one, or two. */
      separatorBefore: z.union([z.literal(0), z.literal(1), z.literal(2)]),
      newline: z.enum(['\n', '\r\n']),
    })
    .nullable(),
  settings: z
    .strictObject({
      path: absolutePathSchema,
      created: z.boolean(),
      /** Digest of the pristine file setup created; null when setup preserved a user file. */
      createdHash: sha256Schema.nullable(),
      hash: sha256Schema,
    })
    .refine((settings) => !settings.created || settings.createdHash !== null, {
      error: 'created settings need a createdHash',
      path: ['createdHash'],
    }),
  backups: z.array(absolutePathSchema).max(50),
});
export type SetupManifest = z.infer<typeof setupManifestSchema>;

export type SetupErrorCode = 'invalid-input' | 'conflict' | 'io';

export type SetupConflictReason =
  | 'agents-symlink'
  | 'agents-unreadable'
  | 'directory-target'
  | 'managed-block-malformed'
  | 'managed-block-missing'
  | 'managed-block-modified'
  | 'manifest-invalid'
  | 'manifest-missing'
  | 'manifest-path-mismatch'
  | 'manifest-scope-mismatch'
  | 'rollback-failed'
  | 'root-missing'
  | 'settings-invalid'
  | 'settings-symlink'
  | 'concurrent-change'
  | 'unsafe-path'
  | 'unsupported-downgrade'
  | 'version-mismatch';

/** Setup failures carry a stable reason but never file contents or user text. */
export class SetupError extends Error {
  readonly code: SetupErrorCode;
  readonly reason: SetupConflictReason | undefined;
  readonly path: string | undefined;

  constructor(
    code: SetupErrorCode,
    message: string,
    details: { readonly reason?: SetupConflictReason; readonly path?: string } = {},
  ) {
    super(message);
    this.name = 'SetupError';
    this.code = code;
    this.reason = details.reason;
    this.path = details.path;
  }
}

export type SetupActionKind =
  | 'append-agents-block'
  | 'preserve-agents'
  | 'update-agents-block'
  | 'remove-agents-block'
  | 'remove-agents-file'
  | 'create-settings'
  | 'preserve-settings'
  | 'remove-settings'
  | 'write-manifest'
  | 'remove-manifest'
  | 'clear-merge-policy';

export interface SetupAction {
  readonly kind: SetupActionKind;
  readonly path: string;
  readonly summary: string;
  readonly backupPath?: string;
}

export interface SetupPlan {
  readonly scope: SetupScope;
  readonly root: string;
  readonly pluginVersion: string;
  /** Next persisted policy value: true, false, or null after clearing it. */
  readonly mergeAgents: boolean | null;
  readonly paths: SetupPaths;
  readonly actions: readonly SetupAction[];
  readonly changed: boolean;
  readonly nextAgents: string | undefined;
  readonly nextSettings: string | undefined;
  readonly nextManifest: SetupManifest;
  readonly backupPath: string | undefined;
  /** Content digests observed during planning; application refuses to overwrite changes. */
  readonly expected: {
    readonly agentsHash: string | undefined;
    readonly settingsHash: string | undefined;
    readonly manifestHash: string | undefined;
  };
}

export interface SetupResult {
  readonly changed: boolean;
  readonly actions: readonly SetupAction[];
  readonly agentsPath: string;
  readonly settingsPath: string;
  readonly manifestPath: string;
  readonly backupPath: string | undefined;
}
