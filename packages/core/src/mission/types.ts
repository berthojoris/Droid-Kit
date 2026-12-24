import { z } from 'zod';

import {
  SCHEMA_VERSION,
  absolutePathSchema,
  nonNegativeIntSchema,
  opaqueIdSchema,
  sha256Schema,
  utcTimestampSchema,
} from '../domain/index.js';

export const MISSION_MAX_TASKS = 100;
export const MISSION_MAX_INPUT_BYTES = 262_144;
export const MISSION_MAX_PROMPT_LENGTH = 16_000;

export const missionTaskStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
  'blocked',
  'skipped',
]);
export type MissionTaskStatus = z.infer<typeof missionTaskStatusSchema>;

export const missionStatusSchema = z.enum([
  'planned',
  'running',
  'completed',
  'failed',
  'blocked',
  'cancelled',
]);
export type MissionStatus = z.infer<typeof missionStatusSchema>;

export const missionInputFormatSchema = z.enum(['json', 'markdown']);
export type MissionInputFormat = z.infer<typeof missionInputFormatSchema>;

export const missionTaskSchema = z.strictObject({
  id: opaqueIdSchema,
  title: z.string().min(1).max(200),
  prompt: z.string().min(1).max(MISSION_MAX_PROMPT_LENGTH),
  status: missionTaskStatusSchema,
  attempts: nonNegativeIntSchema,
  startedAt: utcTimestampSchema.optional(),
  endedAt: utcTimestampSchema.optional(),
  exitCode: z.int().optional(),
  summary: z.string().max(4096).optional(),
  evidencePath: z.string().max(512).optional(),
});
export type MissionTask = z.infer<typeof missionTaskSchema>;

const missionInputSchema = z.strictObject({
  name: z.string().min(1).max(256),
  format: missionInputFormatSchema,
  sha256: sha256Schema,
  text: z.string().min(1).max(MISSION_MAX_INPUT_BYTES),
});

export const missionRecordSchema = z
  .strictObject({
    schemaVersion: z.literal(SCHEMA_VERSION),
    missionId: opaqueIdSchema,
    title: z.string().min(1).max(200),
    projectRoot: absolutePathSchema,
    input: missionInputSchema,
    tasks: z.array(missionTaskSchema).min(1).max(MISSION_MAX_TASKS),
    status: missionStatusSchema,
    approvedAt: utcTimestampSchema.optional(),
    approvedBy: z
      .string()
      .min(1)
      .max(128)
      .refine((value) => value.trim().length > 0, 'approvedBy must not be blank')
      .optional(),
    createdAt: utcTimestampSchema,
    updatedAt: utcTimestampSchema,
    revision: z.int().positive(),
    activeTaskId: opaqueIdSchema.optional(),
    lastError: z.enum(['cancelled', 'failed', 'blocked', 'timeout']).optional(),
  })
  .superRefine((record, context) => {
    const ids = new Set<string>();
    const folded = new Set<string>();
    for (const [index, task] of record.tasks.entries()) {
      const key = task.id.toLowerCase();
      if (ids.has(task.id) || folded.has(key)) {
        context.addIssue({
          code: 'custom',
          path: ['tasks', index, 'id'],
          message: 'mission task ids must be unique case-insensitively',
        });
      }
      ids.add(task.id);
      folded.add(key);
    }
    if ((record.approvedAt === undefined) !== (record.approvedBy === undefined)) {
      context.addIssue({
        code: 'custom',
        path: ['approvedAt'],
        message: 'approvedAt and approvedBy must be present together',
      });
    }
    if (record.activeTaskId !== undefined && !ids.has(record.activeTaskId)) {
      context.addIssue({
        code: 'custom',
        path: ['activeTaskId'],
        message: 'activeTaskId must name a mission task',
      });
    }
  });
export type MissionRecord = z.infer<typeof missionRecordSchema>;

export const missionEvidenceSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  missionId: opaqueIdSchema,
  taskId: opaqueIdSchema,
  attempt: z.int().positive(),
  status: missionTaskStatusSchema,
  startedAt: utcTimestampSchema,
  endedAt: utcTimestampSchema,
  exitCode: z.int().optional(),
  summary: z.string().max(4096).optional(),
});
export type MissionEvidence = z.infer<typeof missionEvidenceSchema>;

export const missionTaskResultSchema = z.strictObject({
  status: z.enum(['completed', 'failed', 'blocked']),
  exitCode: z.int().optional(),
  summary: z.string().max(4096).optional(),
});
export type MissionTaskResult = z.infer<typeof missionTaskResultSchema>;

export const missionStatusViewSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  missionId: opaqueIdSchema,
  title: z.string().min(1).max(200),
  status: missionStatusSchema,
  revision: z.int().positive(),
  approved: z.boolean(),
  inputSha256: sha256Schema,
  inputFormat: missionInputFormatSchema,
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
  activeTaskId: opaqueIdSchema.optional(),
  lastError: z.enum(['cancelled', 'failed', 'blocked', 'timeout']).optional(),
  counts: z.strictObject({
    pending: nonNegativeIntSchema,
    running: nonNegativeIntSchema,
    completed: nonNegativeIntSchema,
    failed: nonNegativeIntSchema,
    blocked: nonNegativeIntSchema,
    skipped: nonNegativeIntSchema,
  }),
  tasks: z.array(
    z.strictObject({
      id: opaqueIdSchema,
      title: z.string().min(1).max(200),
      status: missionTaskStatusSchema,
      attempts: nonNegativeIntSchema,
      startedAt: utcTimestampSchema.optional(),
      endedAt: utcTimestampSchema.optional(),
      exitCode: z.int().optional(),
      summary: z.string().max(4096).optional(),
    }),
  ),
});
export type MissionStatusView = z.infer<typeof missionStatusViewSchema>;

export const missionPlanSchema = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  title: z.string().min(1).max(200),
  tasks: z
    .array(
      z.strictObject({
        id: opaqueIdSchema,
        title: z.string().min(1).max(200),
        prompt: z.string().min(1).max(MISSION_MAX_PROMPT_LENGTH),
      }),
    )
    .min(1)
    .max(MISSION_MAX_TASKS),
});
export type MissionPlan = z.infer<typeof missionPlanSchema>;
