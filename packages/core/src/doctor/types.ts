import { z } from 'zod';

import { absolutePathSchema, utcTimestampSchema } from '../domain/index.js';

export const DOCTOR_CHECK_IDS = [
  'cli',
  'engine',
  'auth',
  'models',
  'worktree',
  'hooks',
  'plugin-scope',
  'settings',
  'state',
] as const;
export const doctorCheckIdSchema = z.enum(DOCTOR_CHECK_IDS);
export type DoctorCheckId = z.infer<typeof doctorCheckIdSchema>;

export const DOCTOR_CHECK_STATUSES = ['pass', 'warn', 'fail', 'skipped'] as const;
export const doctorCheckStatusSchema = z.enum(DOCTOR_CHECK_STATUSES);
export type DoctorCheckStatus = z.infer<typeof doctorCheckStatusSchema>;

export const DOCTOR_REPORT_STATUSES = ['ready', 'ready-with-warnings', 'not-ready'] as const;
export const doctorReportStatusSchema = z.enum(DOCTOR_REPORT_STATUSES);
export type DoctorReportStatus = z.infer<typeof doctorReportStatusSchema>;

export const EXPECTED_HOOK_EVENTS = 9 as const;

const doctorCliSchema = z.strictObject({
  available: z.boolean(),
  version: z.string().min(1).max(128).optional(),
});

const doctorEngineSchema = z.strictObject({
  available: z.boolean(),
  backend: z.enum(['sdk', 'exec']),
  version: z.string().min(1).max(128).optional(),
});

const doctorAuthSchema = z.strictObject({
  mode: z.enum(['live', 'skip']),
  status: z.enum(['pass', 'fail', 'skipped']),
  message: z.string().max(500).optional(),
});

const doctorModelsSchema = z.strictObject({
  available: z.boolean(),
  requested: z.string().min(1).max(128),
  discovered: z.array(z.string().min(1).max(128)).max(500),
  message: z.string().max(500).optional(),
});

const doctorWorktreeSchema = z.strictObject({
  available: z.boolean(),
  message: z.string().max(500).optional(),
});

const doctorHooksSchema = z.strictObject({
  registered: z.int().min(0).max(64),
  malformed: z.int().min(0).max(64),
});

const doctorPluginSchema = z.strictObject({
  manifestValid: z.boolean(),
  installedScope: z.enum(['project', 'user', 'none']),
  version: z.string().min(1).max(128).optional(),
});

const doctorSettingsSchema = z.strictObject({
  valid: z.boolean(),
  path: absolutePathSchema,
});

const doctorStateSchema = z.strictObject({
  writable: z.boolean(),
});

export const doctorInputSchema = z.strictObject({
  /** Scope the operator asked DroidKit to run in; the installed plugin must match. */
  expectedScope: z.enum(['project', 'user']),
  cli: doctorCliSchema,
  engine: doctorEngineSchema,
  auth: doctorAuthSchema,
  models: doctorModelsSchema,
  worktree: doctorWorktreeSchema,
  hooks: doctorHooksSchema,
  plugin: doctorPluginSchema,
  settings: doctorSettingsSchema,
  state: doctorStateSchema.optional(),
});
export type DoctorInput = z.infer<typeof doctorInputSchema>;

export interface DoctorCheck {
  readonly id: DoctorCheckId;
  readonly title: string;
  readonly status: DoctorCheckStatus;
  readonly summary: string;
}

export interface DoctorReport {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly status: DoctorReportStatus;
  readonly productionReady: boolean;
  /** Static install/runtime prerequisites excluding the optional live auth smoke. */
  readonly installedReady: boolean;
  /** Installed readiness plus a passing live auth smoke. */
  readonly runtimeReady: boolean;
  readonly expectedScope: 'project' | 'user';
  readonly checks: readonly DoctorCheck[];
  readonly authSmoke: 'pass' | 'fail' | 'skipped';
  readonly issues: readonly string[];
}

export const doctorReportSchema = z.strictObject({
  schemaVersion: z.literal(1),
  generatedAt: utcTimestampSchema,
  status: doctorReportStatusSchema,
  productionReady: z.boolean(),
  installedReady: z.boolean(),
  runtimeReady: z.boolean(),
  expectedScope: z.enum(['project', 'user']),
  checks: z.array(
    z.strictObject({
      id: doctorCheckIdSchema,
      title: z.string().min(1),
      status: doctorCheckStatusSchema,
      summary: z.string().min(1),
    }),
  ),
  authSmoke: z.enum(['pass', 'fail', 'skipped']),
  issues: z.array(z.string().min(1)),
});
