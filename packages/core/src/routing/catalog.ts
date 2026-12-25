import { z } from 'zod';

import type { Effort } from '../domain/index.js';

/** Effort values a native model may advertise; DroidKit only requests the domain subset. */
export const HOST_EFFORTS = [
  'none',
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;
export const hostEffortSchema = z.enum(HOST_EFFORTS);
export type HostEffort = z.infer<typeof hostEffortSchema>;

export const MODEL_TIERS = ['light', 'medium', 'heavy'] as const;
export const modelTierSchema = z.enum(MODEL_TIERS);
export type ModelTier = z.infer<typeof modelTierSchema>;

const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;
export const modelIdSchema = z.string().regex(MODEL_ID_PATTERN, 'expected a native model id');

export const modelReasoningSchema = z
  .strictObject({
    supported: z.array(hostEffortSchema).min(1),
    default: hostEffortSchema,
  })
  .refine((value) => new Set(value.supported).size === value.supported.length, {
    error: 'supported efforts must be unique',
    path: ['supported'],
  })
  .refine((value) => value.supported.includes(value.default), {
    error: 'default effort must be supported',
    path: ['default'],
  });
export type ModelReasoning = z.infer<typeof modelReasoningSchema>;

export const modelCatalogEntrySchema = z.strictObject({
  id: modelIdSchema,
  displayName: z.string().min(1).max(128).optional(),
  /** `null` means the model exposes no reasoning control at all. */
  reasoning: modelReasoningSchema.nullable(),
});
export type ModelCatalogEntry = z.infer<typeof modelCatalogEntrySchema>;

export const modelCatalogSchema = z
  .strictObject({
    /** Where the list came from, e.g. `droid-exec-help` or `sdk-listModels`. */
    source: z.string().min(1).max(64),
    entries: z.array(modelCatalogEntrySchema),
  })
  .refine(
    (catalog) => new Set(catalog.entries.map((entry) => entry.id)).size === catalog.entries.length,
    {
      error: 'model ids must be unique',
      path: ['entries'],
    },
  );
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;

/** Validates an external capability list before routing trusts any id or effort. */
export const parseModelCatalog = (input: unknown): ModelCatalog => modelCatalogSchema.parse(input);

export const findModel = (catalog: ModelCatalog, modelId: string): ModelCatalogEntry | undefined =>
  catalog.entries.find((entry) => entry.id === modelId);

export const supportsEffort = (entry: ModelCatalogEntry, effort: Effort): boolean =>
  entry.reasoning !== null && entry.reasoning.supported.includes(effort);

export const hostDefaultEffort = (entry: ModelCatalogEntry): HostEffort | null =>
  entry.reasoning?.default ?? null;
