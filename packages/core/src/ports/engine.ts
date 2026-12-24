import { z } from 'zod';

import {
  SCHEMA_VERSION,
  agentSpecSchema,
  eventIdSchema,
  evidenceStatusSchema,
  nonNegativeIntSchema,
  opaqueIdSchema,
  sessionBackendSchema,
  sessionRefSchema,
  toolNameSchema,
  utcTimestampSchema,
  type AgentSpec,
  type SessionBackend,
  type SessionRef,
} from '../domain/index.js';

import type { CapabilityReport } from './capability.js';

const engineEventBase = {
  schemaVersion: z.literal(SCHEMA_VERSION),
  eventId: eventIdSchema,
  at: utcTimestampSchema,
};

export const engineSessionEventSchema = z.strictObject({
  ...engineEventBase,
  type: z.literal('session'),
  status: z.enum(['started', 'working', 'completed', 'failed', 'cancelled']),
  detail: z.string().max(1024).optional(),
});

export const engineMessageEventSchema = z.strictObject({
  ...engineEventBase,
  type: z.literal('message'),
  role: z.enum(['assistant', 'system']),
  text: z.string().max(16_000),
});

export const engineToolEventSchema = z.strictObject({
  ...engineEventBase,
  type: z.literal('tool'),
  phase: z.enum(['started', 'completed', 'failed']),
  name: toolNameSchema,
  callId: opaqueIdSchema.optional(),
  detail: z.string().max(1024).optional(),
});

export const engineUsageEventSchema = z.strictObject({
  ...engineEventBase,
  type: z.literal('usage'),
  inputTokens: nonNegativeIntSchema.optional(),
  outputTokens: nonNegativeIntSchema.optional(),
  costUsd: z.number().nonnegative().optional(),
  costKnown: z.boolean(),
});

export const engineErrorEventSchema = z.strictObject({
  ...engineEventBase,
  type: z.literal('error'),
  code: z.string().min(1).max(128),
  message: z.string().min(1).max(4096),
  retryable: z.boolean(),
});

export const engineResultEventSchema = z.strictObject({
  ...engineEventBase,
  type: z.literal('result'),
  status: evidenceStatusSchema,
  summary: z.string().max(4096).optional(),
});

/** Normalized engine event. Adapters own the mapping from their actual wire protocol. */
export const engineEventSchema = z.discriminatedUnion('type', [
  engineSessionEventSchema,
  engineMessageEventSchema,
  engineToolEventSchema,
  engineUsageEventSchema,
  engineErrorEventSchema,
  engineResultEventSchema,
]);
export type EngineEvent = z.infer<typeof engineEventSchema>;
export type EngineEventType = EngineEvent['type'];

type EventBaseKeys = 'schemaVersion' | 'eventId' | 'at';
export type EngineEventDraft =
  | Omit<z.infer<typeof engineSessionEventSchema>, EventBaseKeys>
  | Omit<z.infer<typeof engineMessageEventSchema>, EventBaseKeys>
  | Omit<z.infer<typeof engineToolEventSchema>, EventBaseKeys>
  | Omit<z.infer<typeof engineUsageEventSchema>, EventBaseKeys>
  | Omit<z.infer<typeof engineErrorEventSchema>, EventBaseKeys>
  | Omit<z.infer<typeof engineResultEventSchema>, EventBaseKeys>;

/**
 * Engine-neutral facade. The SDK and exec adapters implement the same contract; callers never
 * import a provider SDK or spawn a process directly.
 */
export interface EnginePort {
  readonly backend: SessionBackend;
  discover(): Promise<CapabilityReport>;
  start(spec: AgentSpec, signal: AbortSignal): Promise<SessionRef>;
  resume(ref: SessionRef, spec: AgentSpec, signal: AbortSignal): Promise<SessionRef>;
  events(ref: SessionRef, signal: AbortSignal): AsyncIterable<EngineEvent>;
  interrupt(ref: SessionRef): Promise<void>;
}

/** Digest helper used by adapters that persist a normalized stream; no provider fields leak. */
export const engineAgentSpecSchema = agentSpecSchema;
export const engineSessionRefSchema = sessionRefSchema;
export const engineBackendSchema = sessionBackendSchema;
