import { z } from 'zod';

import { toolNameSchema, type EngineEventDraft, type EvidenceStatus } from '@droidkit/core';

const usageWireSchema = z.looseObject({
  input_tokens: z.number().nonnegative().optional(),
  output_tokens: z.number().nonnegative().optional(),
  cache_read_input_tokens: z.number().nonnegative().optional(),
  cache_creation_input_tokens: z.number().nonnegative().optional(),
  factory_credits: z.number().nonnegative().optional(),
});

export const execJsonResultSchema = z.looseObject({
  type: z.literal('result'),
  subtype: z.string().optional(),
  is_error: z.boolean().optional(),
  result: z.string().optional(),
  session_id: z.string().min(1).optional(),
  usage: usageWireSchema.optional(),
});
export type ExecJsonResult = z.infer<typeof execJsonResultSchema>;

export const execStreamEventSchema = z.looseObject({
  type: z.string().min(1),
});
export type ExecStreamEvent = z.infer<typeof execStreamEventSchema>;

const rpcIdSchema = z.union([z.string(), z.number()]);
const rpcErrorSchema = z.looseObject({
  code: z.int(),
  message: z.string(),
  data: z.unknown().optional(),
});

export const rpcRequestSchema = z.looseObject({
  jsonrpc: z.literal('2.0'),
  type: z.literal('request'),
  id: rpcIdSchema,
  method: z.string().min(1),
  params: z.unknown().optional(),
});
export const rpcResponseSchema = z.looseObject({
  jsonrpc: z.literal('2.0'),
  type: z.literal('response'),
  id: rpcIdSchema.nullable(),
  result: z.unknown().optional(),
  error: rpcErrorSchema.optional(),
});
export const rpcNotificationSchema = z.looseObject({
  jsonrpc: z.literal('2.0'),
  type: z.literal('notification'),
  method: z.string().min(1),
  params: z.unknown().optional(),
});
export const rpcInboundSchema = z.discriminatedUnion('type', [
  rpcRequestSchema,
  rpcResponseSchema,
  rpcNotificationSchema,
]);
export type RpcInbound = z.infer<typeof rpcInboundSchema>;
export type RpcRequest = z.infer<typeof rpcRequestSchema>;
export type RpcNotification = z.infer<typeof rpcNotificationSchema>;
export type RpcErrorPayload = z.infer<typeof rpcErrorSchema>;

export const sessionNotificationEnvelopeSchema = z.looseObject({
  notification: z.looseObject({ type: z.string().min(1) }),
});

export const sessionIdResultSchema = z.looseObject({
  sessionId: z.string().min(1).max(256),
});
export const emptyRpcResultSchema = z.looseObject({});

export const PERMISSION_OPTIONS = [
  'proceed_once',
  'proceed_always',
  'proceed_always_file',
  'proceed_auto_run',
  'proceed_auto_run_low',
  'proceed_auto_run_medium',
  'proceed_auto_run_high',
  'proceed_new_session',
  'proceed_new_session_low',
  'proceed_new_session_medium',
  'proceed_new_session_high',
  'proceed_edit',
  'proceed_always_tools',
  'proceed_always_server',
  'proceed_report_false_positive',
  'cancel',
] as const;
export const permissionOptionSchema = z.enum(PERMISSION_OPTIONS);
export type PermissionOption = z.infer<typeof permissionOptionSchema>;

export class RpcProtocolError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'RpcProtocolError';
  }
}

export const encodeRpcRequest = (id: string, method: string, params?: unknown): string => {
  const message: Record<string, unknown> = {
    jsonrpc: '2.0',
    type: 'request',
    factoryApiVersion: '1.0.0',
    id,
    method,
  };
  if (params !== undefined) message['params'] = params;
  return JSON.stringify(message);
};

export const encodeRpcResponse = (id: string | number, result: unknown): string =>
  JSON.stringify({
    jsonrpc: '2.0',
    type: 'response',
    factoryApiVersion: '1.0.0',
    id,
    result,
  });

export const encodeRpcErrorResponse = (
  id: string | number,
  code: number,
  message: string,
): string =>
  JSON.stringify({
    jsonrpc: '2.0',
    type: 'response',
    factoryApiVersion: '1.0.0',
    id,
    error: { code, message },
  });

export const parseRpcInbound = (line: string): RpcInbound => {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (cause) {
    throw new RpcProtocolError('rpc line is not valid JSON', cause);
  }
  const parsed = rpcInboundSchema.safeParse(value);
  if (!parsed.success) {
    throw new RpcProtocolError('rpc line does not match request, response or notification');
  }
  return parsed.data;
};

export const extractSessionNotification = (message: RpcNotification): unknown => {
  if (message.method !== 'droid.session_notification') return undefined;
  const parsed = sessionNotificationEnvelopeSchema.safeParse(message.params);
  return parsed.success ? parsed.data.notification : undefined;
};

const tokenValue = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;

const usageDraft = (usage: unknown): EngineEventDraft | undefined => {
  if (usage === null || typeof usage !== 'object') return undefined;
  const record = usage as Record<string, unknown>;
  const parsed = usageWireSchema.safeParse(usage);
  const wire = parsed.success ? parsed.data : {};
  const inputTokens = tokenValue(wire.input_tokens ?? record['inputTokens']);
  const outputTokens = tokenValue(wire.output_tokens ?? record['outputTokens']);
  if (inputTokens === undefined && outputTokens === undefined) return undefined;
  return {
    type: 'usage',
    costKnown: false,
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
  };
};

const textFromContent = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    const record = block as Record<string, unknown>;
    if (record['type'] === 'text' && typeof record['text'] === 'string') {
      parts.push(record['text']);
    }
  }
  return parts.join('\n');
};

const statusForReason = (reason: string): EvidenceStatus => {
  if (reason === 'completed') return 'pass';
  if (reason === 'cancelled') return 'fail';
  return 'unknown';
};

const messageDraft = (role: string, text: string): EngineEventDraft | undefined => {
  if (role !== 'assistant' && role !== 'system') return undefined;
  if (text.length === 0) return undefined;
  return { type: 'message', role, text: text.slice(0, 16_000) };
};

const resultDraft = (reason: string): EngineEventDraft => ({
  type: 'result',
  status: statusForReason(reason),
  summary: `exec turn ${reason}`.slice(0, 4096),
});

const toolNameFor = (value: unknown): string => {
  const parsed = toolNameSchema.safeParse(value);
  return parsed.success ? parsed.data : 'Tool';
};

const callIdFor = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(value) ? value : undefined;

const toolStartedDraft = (toolUse: unknown): EngineEventDraft | undefined => {
  if (toolUse === null || typeof toolUse !== 'object') return undefined;
  const record = toolUse as Record<string, unknown>;
  const name = toolNameFor(record['name']);
  const callId = callIdFor(record['id']);
  return {
    type: 'tool',
    phase: 'started',
    name,
    ...(callId === undefined ? {} : { callId }),
  };
};

const toolCompletedDraft = (
  toolUseId: unknown,
  failed: boolean,
  knownName?: string,
): EngineEventDraft | undefined => {
  const callId = callIdFor(toolUseId);
  const name = toolNameFor(knownName ?? 'Tool');
  return {
    type: 'tool',
    phase: failed ? 'failed' : 'completed',
    name,
    ...(callId === undefined ? {} : { callId }),
    ...(failed ? { detail: 'tool reported an error' } : {}),
  };
};

/**
 * Maps Droid `stream-json` events to the engine-neutral vocabulary. Assistant deltas are joined
 * per message; an already emitted `message` record suppresses a duplicate completion.
 */
export class StreamEventMapper {
  private readonly deltas = new Map<string, string>();
  private readonly seen = new Set<string>();
  private sessionSeen = false;

  map(event: unknown): EngineEventDraft[] {
    const parsed = execStreamEventSchema.safeParse(event);
    if (!parsed.success) return [];
    const record = event as Record<string, unknown>;
    switch (parsed.data.type) {
      case 'system': {
        if (this.sessionSeen) return [];
        this.sessionSeen = true;
        return [{ type: 'session', status: 'started', detail: 'exec stream opened' }];
      }
      case 'message': {
        const role = typeof record['role'] === 'string' ? record['role'] : 'assistant';
        const text =
          typeof record['text'] === 'string' ? record['text'] : textFromContent(record['content']);
        const draft = messageDraft(role, text);
        return draft === undefined ? [] : [draft];
      }
      case 'assistant_text_delta': {
        const id = typeof record['messageId'] === 'string' ? record['messageId'] : 'message';
        const delta = typeof record['textDelta'] === 'string' ? record['textDelta'] : '';
        this.deltas.set(id, ((this.deltas.get(id) ?? '') + delta).slice(0, 16_000));
        return [];
      }
      case 'assistant_text_complete': {
        const id = typeof record['messageId'] === 'string' ? record['messageId'] : 'message';
        if (this.seen.has(id)) return [];
        this.seen.add(id);
        const text = this.deltas.get(id) ?? '';
        this.deltas.delete(id);
        const draft = messageDraft('assistant', text);
        return draft === undefined ? [] : [draft];
      }
      case 'tool_call': {
        const draft = toolStartedDraft(record['toolUse']);
        return draft === undefined ? [] : [draft];
      }
      case 'tool_result': {
        const draft = toolCompletedDraft(
          record['toolUseId'],
          record['isError'] === true,
          typeof record['toolName'] === 'string' ? record['toolName'] : undefined,
        );
        return draft === undefined ? [] : [draft];
      }
      case 'completion': {
        const usage = usageDraft(record['usage']);
        const failed = record['is_error'] === true;
        const status: EvidenceStatus = failed ? 'fail' : 'pass';
        const summary = typeof record['result'] === 'string' ? record['result'].slice(0, 4096) : '';
        return [
          ...(usage === undefined ? [] : [usage]),
          {
            type: 'result',
            status,
            ...(summary.length === 0 ? {} : { summary }),
          },
        ];
      }
      case 'error': {
        const message = typeof record['message'] === 'string' ? record['message'] : 'exec error';
        return [
          {
            type: 'error',
            code: typeof record['errorType'] === 'string' ? record['errorType'] : 'exec-error',
            message: message.slice(0, 4096),
            retryable: false,
          },
        ];
      }
      default:
        return [];
    }
  }
}

/** Maps JSON-RPC session notifications; unknown notification types are ignored. */
export class RpcEventMapper {
  private readonly deltas = new Map<string, string>();
  private readonly seen = new Set<string>();
  private readonly toolNames = new Map<string, string>();

  map(notification: unknown): EngineEventDraft[] {
    if (notification === null || typeof notification !== 'object') return [];
    const record = notification as Record<string, unknown>;
    const type = record['type'];
    if (typeof type !== 'string') return [];

    switch (type) {
      case 'create_message': {
        const message = record['message'];
        if (message === null || typeof message !== 'object') return [];
        const messageRecord = message as Record<string, unknown>;
        const id = typeof messageRecord['id'] === 'string' ? messageRecord['id'] : '';
        if (this.seen.has(id)) return [];
        if (id.length > 0) this.seen.add(id);
        const role =
          typeof messageRecord['role'] === 'string' ? messageRecord['role'] : 'assistant';
        const draft = messageDraft(role, textFromContent(messageRecord['content']));
        return draft === undefined ? [] : [draft];
      }
      case 'assistant_text_delta': {
        const id = typeof record['messageId'] === 'string' ? record['messageId'] : 'message';
        const delta = typeof record['textDelta'] === 'string' ? record['textDelta'] : '';
        this.deltas.set(id, ((this.deltas.get(id) ?? '') + delta).slice(0, 16_000));
        return [];
      }
      case 'assistant_text_complete': {
        const id = typeof record['messageId'] === 'string' ? record['messageId'] : 'message';
        if (this.seen.has(id)) return [];
        this.seen.add(id);
        const draft = messageDraft('assistant', this.deltas.get(id) ?? '');
        this.deltas.delete(id);
        return draft === undefined ? [] : [draft];
      }
      case 'tool_call': {
        const toolUse = record['toolUse'];
        if (toolUse !== null && typeof toolUse === 'object') {
          const toolRecord = toolUse as Record<string, unknown>;
          const id = callIdFor(toolRecord['id']);
          if (id !== undefined) this.toolNames.set(id, toolNameFor(toolRecord['name']));
        }
        const draft = toolStartedDraft(toolUse);
        return draft === undefined ? [] : [draft];
      }
      case 'tool_result': {
        const callId = callIdFor(record['toolUseId']);
        const draft = toolCompletedDraft(
          record['toolUseId'],
          record['isError'] === true,
          callId === undefined ? undefined : this.toolNames.get(callId),
        );
        return draft === undefined ? [] : [draft];
      }
      case 'error': {
        const message = typeof record['message'] === 'string' ? record['message'] : 'exec error';
        return [
          {
            type: 'error',
            code: typeof record['errorType'] === 'string' ? record['errorType'] : 'exec-error',
            message: message.slice(0, 4096),
            retryable: false,
          },
        ];
      }
      case 'agent_turn_completed': {
        const reason = typeof record['reason'] === 'string' ? record['reason'] : 'completed';
        const usage = usageDraft(record['tokenUsage']);
        return [...(usage === undefined ? [] : [usage]), resultDraft(reason)];
      }
      default:
        return [];
    }
  }
}

/** Parses the single `-o json` result object. Throws on malformed or partial output. */
export const parseExecJsonResult = (stdout: string): ExecJsonResult => {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) throw new RpcProtocolError('exec json output is empty');
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch (cause) {
    throw new RpcProtocolError('exec json output is not valid JSON', cause);
  }
  const parsed = execJsonResultSchema.safeParse(value);
  if (!parsed.success)
    throw new RpcProtocolError('exec json result does not match the result schema');
  return parsed.data;
};
