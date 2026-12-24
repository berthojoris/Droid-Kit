import { z } from 'zod';

import { sessionBackendSchema, utcTimestampSchema } from '../domain/index.js';

/** Capabilities the host may expose; a missing capability is reported, never assumed. */
export const ENGINE_CAPABILITIES = [
  'session',
  'stream',
  'interrupt',
  'tools',
  'worktree',
  'vision',
  'usage',
  'workstreams',
] as const;
export const engineCapabilitySchema = z.enum(ENGINE_CAPABILITIES);
export type EngineCapability = z.infer<typeof engineCapabilitySchema>;

export const capabilityReportSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    backend: sessionBackendSchema,
    supported: z.array(engineCapabilitySchema).max(ENGINE_CAPABILITIES.length),
    unsupported: z.array(engineCapabilitySchema).max(ENGINE_CAPABILITIES.length),
    checkedAt: utcTimestampSchema,
  })
  .superRefine((report, context) => {
    if (new Set(report.supported).size !== report.supported.length) {
      context.addIssue({ code: 'custom', message: 'supported capabilities must be unique' });
    }
    if (new Set(report.unsupported).size !== report.unsupported.length) {
      context.addIssue({ code: 'custom', message: 'unsupported capabilities must be unique' });
    }
    const overlap = report.supported.filter((capability) =>
      report.unsupported.includes(capability),
    );
    if (overlap.length > 0) {
      context.addIssue({
        code: 'custom',
        message: 'a capability cannot be both supported and unsupported',
      });
    }
  });
export type CapabilityReport = z.infer<typeof capabilityReportSchema>;
