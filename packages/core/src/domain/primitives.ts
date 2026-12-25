import { z } from 'zod';

/**
 * Version stamped on every persisted DroidKit document. A different version is only readable
 * through an explicit migration (see `migration.ts`); documents are never rewritten in place.
 */
export const SCHEMA_VERSION = 1 as const;
export type SchemaVersion = typeof SCHEMA_VERSION;

const UTC_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const GIT_OBJECT_ID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const OPAQUE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const TOOL_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{0,127}$/;
const WINDOWS_ABSOLUTE_PATTERN = /^[A-Za-z]:[\\/]/;
const FORBIDDEN_PATH_SEGMENTS = new Set(['', '.', '..']);

const ISO_UTC_TIMESTAMP = z.iso.datetime({ offset: false });

/** Shared guard for identifiers and human text that must never carry terminal controls. */
export const hasControlCharacters = (value: string): boolean => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
};

/**
 * Timestamps are persisted as ISO-8601 UTC strings ending in `Z`, with no numeric offset,
 * so that journal ordering and hash chaining never depend on the writer's timezone. The ISO
 * check rejects impossible calendar days that `Date.parse` silently normalizes (2024-02-30).
 */
export const utcTimestampSchema = z
  .string()
  .regex(UTC_TIMESTAMP_PATTERN, 'expected an ISO-8601 UTC timestamp ending in "Z"')
  .refine(
    (value) => ISO_UTC_TIMESTAMP.safeParse(value).success,
    'expected a valid calendar date and time',
  );
export type UtcTimestamp = z.infer<typeof utcTimestampSchema>;

/** Lowercase hex only: digests are compared byte-for-byte against upstream manifest values. */
export const sha256Schema = z
  .string()
  .regex(SHA256_PATTERN, 'expected 64 lowercase hex characters');
export type Sha256 = z.infer<typeof sha256Schema>;

/** Git object id, accepting both SHA-1 and SHA-256 repository formats. */
export const gitObjectIdSchema = z
  .string()
  .regex(GIT_OBJECT_ID_PATTERN, 'expected a 40 or 64 character lowercase hex commit id');
export type GitObjectId = z.infer<typeof gitObjectIdSchema>;

/**
 * Opaque domain id for tasks, evidence, plans and agents. The leading letter and restricted
 * charset keep ids usable as file names under `runs/<runId>/` on every supported platform.
 */
export const opaqueIdSchema = z
  .string()
  .regex(OPAQUE_ID_PATTERN, 'expected 1-64 chars starting with a letter');
export type OpaqueId = z.infer<typeof opaqueIdSchema>;

export const eventIdSchema = z.uuid();
export const runIdSchema = z.uuid();
export const taskIdSchema = opaqueIdSchema;
export type TaskId = z.infer<typeof taskIdSchema>;
export const evidenceIdSchema = opaqueIdSchema;
export type EvidenceId = z.infer<typeof evidenceIdSchema>;

/**
 * Locale-independent ordering for opaque ids. JS string comparison uses UTF-16 code units, so the
 * same ids sort identically on every host; `localeCompare` can change with the host locale.
 */
export const compareOpaqueIds = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;
export const planIdSchema = opaqueIdSchema;
export type PlanId = z.infer<typeof planIdSchema>;
export const agentIdSchema = opaqueIdSchema;
export type AgentId = z.infer<typeof agentIdSchema>;

export const positiveIntSchema = z.int().positive();
export const nonNegativeIntSchema = z.int().min(0);

export const maxWorkersSchema = z.int().min(1).max(8);
export const workerCapSchema = z.int().min(1).max(8);
export const maxAttemptsSchema = z.int().min(1).max(10);
export const maxRetriesSchema = z.int().min(0).max(10);
export const QA_MAX_CYCLES = 5;
export const qaMaxCyclesSchema = z.int().min(1).max(QA_MAX_CYCLES);
export const retentionDaysSchema = z.int().min(1).max(3650);

/** Model-supplied tool names, including namespaced MCP tool names. */
export const toolNameSchema = z
  .string()
  .regex(TOOL_NAME_PATTERN, 'expected a tool name of 1-128 word characters');

/**
 * Absolute host path. POSIX, Windows drive and UNC forms are accepted because DroidKit runs on all
 * three platforms; canonicalisation and symlink checks belong to the filesystem adapter.
 */
export const absolutePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      (value.startsWith('/') || WINDOWS_ABSOLUTE_PATTERN.test(value) || value.startsWith('\\\\')) &&
      !value.includes('\0'),
    'expected an absolute path',
  );

/**
 * Repo-relative path in canonical form: no leading separator, no drive or UNC prefix, no
 * `.`/`..` or empty segments. Resolution against a checkout root happens in adapters only.
 */
export const repoRelativePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => {
    if (value.startsWith('/') || value.startsWith('\\')) return false;
    if (WINDOWS_ABSOLUTE_PATTERN.test(value)) return false;
    if (value.includes(':') || value.includes('\0')) return false;
    return value.split(/[\\/]/).every((segment) => !FORBIDDEN_PATH_SEGMENTS.has(segment));
  }, 'expected a normalized repo-relative path');

/**
 * Working directory relative to a checkout. `.` denotes the checkout root; every other value
 * follows the canonical repo-relative rules. Evidence and validator specs both use this shape.
 */
export const workingDirectorySchema = z.union([z.literal('.'), repoRelativePathSchema]);

/**
 * Command argv. DroidKit always spawns with `shell: false`, so line breaks, NUL bytes and empty
 * entries can only come from a command that was flattened into a shell string; they are rejected.
 */
export const redactedArgvSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(4096)
      .refine((arg) => !/[\0\r\n]/.test(arg), 'argv entries must not contain NUL or line breaks'),
  )
  .min(1)
  .max(256);
export type RedactedArgv = z.infer<typeof redactedArgvSchema>;

export const AGENT_ROLES = [
  'leader',
  'planner',
  'architect',
  'critic',
  'reviewer',
  'explore',
  'researcher',
  'executor',
  'team-executor',
  'debugger',
  'test-engineer',
  'designer',
  'git-master',
  'verifier',
  'analyst',
  'code-reviewer',
  'dependency-expert',
  'writer',
  'code-simplifier',
  'vision',
] as const;
export const agentRoleSchema = z.enum(AGENT_ROLES);
export type AgentRole = z.infer<typeof agentRoleSchema>;

/** Native Droid autonomy levels; DroidKit may inherit or narrow them, never escalate. */
export const AUTONOMY_LEVELS = ['inherit', 'off', 'low', 'medium', 'high'] as const;
export const autonomySchema = z.enum(AUTONOMY_LEVELS);
export type Autonomy = z.infer<typeof autonomySchema>;

/** Values accepted by the host `--reasoning-effort` flag for the selected model. */
export const REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export const effortSchema = z.enum(REASONING_EFFORTS);
export type Effort = z.infer<typeof effortSchema>;
