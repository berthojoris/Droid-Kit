import { z } from 'zod';

import { runStatusSchema, utcTimestampSchema, type RunStatus } from '../domain/index.js';

export const HOOK_EVENT_NAMES = [
  'PreToolUse',
  'PostToolUse',
  'UserPromptSubmit',
  'Notification',
  'Stop',
  'SubagentStop',
  'PreCompact',
  'SessionStart',
  'SessionEnd',
] as const;
export const hookEventNameSchema = z.enum(HOOK_EVENT_NAMES);
export type HookEventName = z.infer<typeof hookEventNameSchema>;

export const HOOK_INPUT_LIMIT_BYTES = 1_048_576 as const;

const sessionIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => !value.includes('\u0000') && !value.includes('\r') && !value.includes('\n'),
    'session id must not contain control breaks',
  );

const textPathSchema = z.string().min(1).max(8192);
const toolInputSchema = z.record(z.string(), z.unknown());

const hookBaseShape = {
  session_id: sessionIdSchema,
  transcript_path: textPathSchema,
  cwd: textPathSchema,
  permission_mode: z.enum(['off', 'spec', 'auto-low', 'auto-medium', 'auto-high']),
  message_id: z.string().min(1).max(256).optional(),
};

const preToolUseSchema = z.strictObject({
  ...hookBaseShape,
  hook_event_name: z.literal('PreToolUse'),
  tool_name: z.string().min(1).max(256),
  tool_input: toolInputSchema,
});

const postToolUseSchema = z.strictObject({
  ...hookBaseShape,
  hook_event_name: z.literal('PostToolUse'),
  tool_name: z.string().min(1).max(256),
  tool_input: toolInputSchema,
  tool_response: z.unknown().refine((value) => value !== undefined, 'tool_response is required'),
});

const userPromptSubmitSchema = z.strictObject({
  ...hookBaseShape,
  hook_event_name: z.literal('UserPromptSubmit'),
  prompt: z.string().max(HOOK_INPUT_LIMIT_BYTES),
  has_images: z.boolean().optional(),
  session_title: z.string().max(1000).optional(),
});

const notificationSchema = z.strictObject({
  ...hookBaseShape,
  hook_event_name: z.literal('Notification'),
  message: z.string().max(10_000),
  notification_type: z.enum(['permission_prompt', 'idle_prompt', 'elicitation_dialog']),
});

const stopSchema = z.strictObject({
  ...hookBaseShape,
  hook_event_name: z.literal('Stop'),
  stop_hook_active: z.boolean(),
  tool_execution_count: z.int().min(0),
  elapsed_time: z.int().min(0),
});

const subagentStopSchema = z.strictObject({
  ...hookBaseShape,
  hook_event_name: z.literal('SubagentStop'),
  stop_hook_active: z.boolean(),
  tool_execution_count: z.int().min(0),
  elapsed_time: z.int().min(0),
  calling_session_id: sessionIdSchema.optional(),
});

const preCompactSchema = z.strictObject({
  ...hookBaseShape,
  hook_event_name: z.literal('PreCompact'),
  trigger: z.enum(['manual', 'auto']),
  custom_instructions: z.string().max(10_000).optional(),
  message_count: z.int().min(0),
  estimated_tokens: z.int().min(0).optional(),
});

const sessionStartSchema = z.strictObject({
  ...hookBaseShape,
  hook_event_name: z.literal('SessionStart'),
  source: z.enum(['startup', 'resume', 'clear', 'compact']),
  previous_session_id: sessionIdSchema.optional(),
  calling_session_id: sessionIdSchema.optional(),
  CLAUDE_ENV_FILE: textPathSchema.optional(),
});

const sessionEndSchema = z.strictObject({
  ...hookBaseShape,
  hook_event_name: z.literal('SessionEnd'),
  reason: z.enum(['clear', 'logout', 'prompt_input_exit', 'other']),
  session_duration_ms: z.int().min(0),
  message_count: z.int().min(0),
});

export const hookInputSchema = z.discriminatedUnion('hook_event_name', [
  preToolUseSchema,
  postToolUseSchema,
  userPromptSubmitSchema,
  notificationSchema,
  stopSchema,
  subagentStopSchema,
  preCompactSchema,
  sessionStartSchema,
  sessionEndSchema,
]);
export type HookInput = z.infer<typeof hookInputSchema>;

export type HookInputErrorCode = 'input-too-large' | 'invalid-json' | 'invalid-input';

export class HookInputError extends Error {
  readonly code: HookInputErrorCode;

  constructor(code: HookInputErrorCode, message: string) {
    super(message);
    this.name = 'HookInputError';
    this.code = code;
  }
}

export const hookContinuationSchema = z.strictObject({
  attempts: z.int().min(0).max(100),
  maxAttempts: z.int().min(0).max(100),
  cooldownMs: z.int().min(0).max(3_600_000),
  lastContinuationAt: utcTimestampSchema.optional(),
});
export type HookContinuation = z.infer<typeof hookContinuationSchema>;

export const hookSessionBindingSchema = z.strictObject({
  sessionId: sessionIdSchema,
  runId: z.uuid(),
  status: runStatusSchema,
  pendingTasks: z.int().min(0).max(10_000),
  continuation: hookContinuationSchema.optional(),
});
export type HookSessionBinding = z.infer<typeof hookSessionBindingSchema>;

export const DEFAULT_MAX_CONTINUATIONS = 2 as const;
export const DEFAULT_CONTINUATION_COOLDOWN_MS = 30_000 as const;

/** Run states where unfinished work may justify a bounded continuation. */
export const CONTINUABLE_RUN_STATUSES = [
  'clarifying',
  'planning',
  'reviewing-plan',
  'planned',
  'ready',
  'executing',
  'verifying',
  'reviewing-code',
] as const satisfies readonly RunStatus[];

export const HOOK_RUNTIME_STATE_VERSION = 1 as const;

/**
 * Project-local binding written by the workflow runtime and read by the generated hook. The run
 * id is the authority; a session id that does not match the state file is ignored.
 */
export const hookRuntimeStateSchema = z.strictObject({
  schemaVersion: z.literal(HOOK_RUNTIME_STATE_VERSION),
  sessionId: sessionIdSchema,
  runId: z.uuid(),
  status: runStatusSchema,
  pendingTasks: z.int().min(0).max(10_000),
  cancelled: z.boolean().optional(),
  continuation: hookContinuationSchema,
});
export type HookRuntimeState = z.infer<typeof hookRuntimeStateSchema>;

export const hookOutputSchema = z
  .strictObject({
    decision: z.literal('block').optional(),
    reason: z.string().min(1).max(2000).optional(),
  })
  .refine((output) => (output.decision === 'block') === (output.reason !== undefined), {
    error: 'a block decision requires a reason and a reason requires a block decision',
  });
export type HookOutput = z.infer<typeof hookOutputSchema>;

export const HOOK_DIAGNOSTIC_CODES = [
  'input-too-large',
  'invalid-json',
  'invalid-input',
  'invalid-binding',
  'unowned-session',
  'reentry-guard',
  'terminal-run',
  'no-pending-work',
  'continuation-cap',
  'continuation-cooldown',
  'duplicate-event',
  'ledger-unavailable',
] as const;
export const hookDiagnosticCodeSchema = z.enum(HOOK_DIAGNOSTIC_CODES);
export type HookDiagnosticCode = z.infer<typeof hookDiagnosticCodeSchema>;

export interface HookDiagnostic {
  readonly code: HookDiagnosticCode;
  readonly message: string;
}

export interface HookResult {
  readonly output: HookOutput;
  readonly diagnostics: readonly HookDiagnostic[];
  readonly matchedRunId?: string;
  /** Persist this state after a granted continuation; the next Stop must observe it. */
  readonly continuationUpdate?: {
    readonly attempts: number;
    readonly lastContinuationAt: string;
  };
}

export interface HookEventClaim {
  readonly eventId: string;
  readonly event: HookEventName;
  readonly sessionId: string;
  readonly at: string;
}

/**
 * Atomic first-writer-wins claim for one host event. Implementations must make concurrent claims
 * for the same event id return `duplicate` for every caller except one.
 */
export interface HookEventLedger {
  claim(claim: HookEventClaim): Promise<'claimed' | 'duplicate'>;
}

export interface HookBridgeContext {
  readonly now: Date;
  readonly bindings: readonly HookSessionBinding[];
  readonly ledger: HookEventLedger;
  readonly maxContinuations?: number;
  readonly cooldownMs?: number;
}
