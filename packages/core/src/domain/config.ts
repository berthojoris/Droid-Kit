import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  autonomySchema,
  maxRetriesSchema,
  maxWorkersSchema,
  positiveIntSchema,
  qaMaxCyclesSchema,
  retentionDaysSchema,
  workerCapSchema,
} from './primitives.js';

export const EXECUTION_BACKENDS = ['auto', 'sdk', 'exec'] as const;
export const executionBackendSchema = z.enum(EXECUTION_BACKENDS);
export type ExecutionBackend = z.infer<typeof executionBackendSchema>;

const MODEL_REFERENCE_PATTERN = /^(?:inherit|[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127})$/;

/** Either inherit the host model for a tier/role or name an exact configured model id. */
export const modelReferenceSchema = z
  .string()
  .regex(MODEL_REFERENCE_PATTERN, 'expected "inherit" or an exact model id');
export type ModelReference = z.infer<typeof modelReferenceSchema>;

/** Settings use the documented role names, not the internal agent role enum. */
export const configRoleKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,63}$/, 'expected a lowercase role id');
export type ConfigRoleKey = z.infer<typeof configRoleKeySchema>;

export const executionSettingsSchema = z.strictObject({
  backend: executionBackendSchema,
  maxWorkers: maxWorkersSchema,
  workerCap: workerCapSchema,
  maxRetries: maxRetriesSchema,
  taskTimeoutMs: positiveIntSchema,
  runTimeoutMs: positiveIntSchema,
  qaMaxCycles: qaMaxCyclesSchema,
  autonomy: autonomySchema,
});
export type ExecutionSettings = z.infer<typeof executionSettingsSchema>;

export const modelTiersSchema = z.strictObject({
  light: modelReferenceSchema,
  medium: modelReferenceSchema,
  heavy: modelReferenceSchema,
});
export type ModelTiers = z.infer<typeof modelTiersSchema>;

export const modelSettingsSchema = z.strictObject({
  tiers: modelTiersSchema,
  roles: z.record(configRoleKeySchema, modelReferenceSchema),
  allowFallback: z.boolean(),
});
export type ModelSettings = z.infer<typeof modelSettingsSchema>;

export const featureFlagsSchema = z.strictObject({
  notifications: z.boolean(),
  workstreams: z.boolean(),
  mcp: z.boolean(),
  externalAdvisors: z.boolean(),
  visualBrowser: z.boolean(),
});
export type FeatureFlags = z.infer<typeof featureFlagsSchema>;

export const loggingSettingsSchema = z.strictObject({
  retentionDays: retentionDaysSchema,
  includeTranscripts: z.boolean(),
  redact: z.boolean(),
});
export type LoggingSettings = z.infer<typeof loggingSettingsSchema>;

export const gitSettingsSchema = z.strictObject({
  isolateWriters: z.boolean(),
  /** Policy: DroidKit never pushes. The literal stops a hand-edited settings file from enabling it. */
  autoPush: z.literal(false),
});
export type GitSettings = z.infer<typeof gitSettingsSchema>;

const omdConfigBaseSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  /** Overrides the default `.omd` state root, e.g. to keep state outside the checkout. */
  stateRoot: absolutePathSchema.optional(),
  execution: executionSettingsSchema,
  models: modelSettingsSchema,
  features: featureFlagsSchema,
  logging: loggingSettingsSchema,
  git: gitSettingsSchema,
});

export const omdConfigSchema = omdConfigBaseSchema
  .refine((config) => config.execution.maxWorkers <= config.execution.workerCap, {
    error: 'maxWorkers must not exceed workerCap',
    path: ['execution', 'maxWorkers'],
  })
  .refine((config) => config.execution.runTimeoutMs >= config.execution.taskTimeoutMs, {
    error: 'runTimeoutMs must be at least taskTimeoutMs',
    path: ['execution', 'runTimeoutMs'],
  });
export type OmdConfig = z.infer<typeof omdConfigSchema>;

export const DEFAULT_CONFIG = {
  schemaVersion: SCHEMA_VERSION,
  execution: {
    backend: 'auto',
    maxWorkers: 3,
    workerCap: 8,
    maxRetries: 2,
    taskTimeoutMs: 1_800_000,
    runTimeoutMs: 7_200_000,
    qaMaxCycles: 5,
    autonomy: 'inherit',
  },
  models: {
    tiers: {
      light: 'inherit',
      medium: 'inherit',
      heavy: 'inherit',
    },
    roles: {
      executor: 'inherit',
      'team-executor': 'inherit',
      'code-reviewer': 'inherit',
    },
    allowFallback: false,
  },
  features: {
    workstreams: false,
    mcp: false,
    externalAdvisors: false,
    notifications: false,
    visualBrowser: false,
  },
  logging: {
    retentionDays: 14,
    includeTranscripts: false,
    redact: true,
  },
  git: {
    isolateWriters: true,
    autoPush: false,
  },
} as const satisfies OmdConfig;
