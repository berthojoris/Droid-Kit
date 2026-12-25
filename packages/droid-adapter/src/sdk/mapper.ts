import { z } from 'zod';

import { PortError, type EngineEventDraft } from '@droidkit/core';

const tokenUsageSchema = z.looseObject({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
});

const resultSchema = z.looseObject({
  type: z.literal('result'),
  success: z.boolean(),
  subtype: z.string().optional(),
  text: z.string().optional(),
  tokenUsage: tokenUsageSchema.nullish(),
});

const assistantSchema = z.looseObject({
  type: z.literal('assistant'),
  text: z.string(),
});

const toolCallSchema = z.looseObject({
  type: z.literal('tool_call'),
  name: z.string().min(1).max(128),
  toolUseId: z.string().min(1).max(256),
});

const toolResultSchema = z.looseObject({
  type: z.literal('tool_result'),
  toolName: z.string().min(1).max(128),
  toolUseId: z.string().min(1).max(256),
  isError: z.boolean().optional(),
});

const errorSchema = z.looseObject({
  type: z.literal('error'),
  message: z.string().min(1),
  errorType: z.string().min(1).max(128).optional(),
});

const tokenUsageEventSchema = z.looseObject({
  type: z.literal('token_usage_update'),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
});

const MAX_SUMMARY = 4096;

const usageDraft = (
  usage: z.infer<typeof tokenUsageSchema> | null | undefined,
): EngineEventDraft | null => {
  if (usage === null || usage === undefined) return null;
  return {
    type: 'usage',
    ...(usage.inputTokens === undefined ? {} : { inputTokens: usage.inputTokens }),
    ...(usage.outputTokens === undefined ? {} : { outputTokens: usage.outputTokens }),
    costKnown: false,
  };
};

const resultDrafts = (message: z.infer<typeof resultSchema>): EngineEventDraft[] => {
  const drafts: EngineEventDraft[] = [];
  const usage = usageDraft(message.tokenUsage);
  if (usage !== null) drafts.push(usage);
  const summary = message.text?.slice(0, MAX_SUMMARY);
  drafts.push({
    type: 'result',
    status: message.success ? 'pass' : 'fail',
    ...(summary === undefined || summary.length === 0 ? {} : { summary }),
  });
  return drafts;
};

/**
 * Maps the SDK's documented message-level stream to DroidKit events. Unknown event types are
 * ignored; a known type with an invalid payload fails closed instead of becoming a pass.
 */
export const mapSdkStreamMessage = (input: unknown): EngineEventDraft[] => {
  const type =
    typeof input === 'object' && input !== null && 'type' in input
      ? (input as { type?: unknown }).type
      : undefined;

  try {
    switch (type) {
      case 'result':
        return resultDrafts(resultSchema.parse(input));
      case 'assistant': {
        const message = assistantSchema.parse(input);
        return message.text.length === 0
          ? []
          : [{ type: 'message', role: 'assistant', text: message.text.slice(0, 16_000) }];
      }
      case 'tool_call': {
        const message = toolCallSchema.parse(input);
        return [
          {
            type: 'tool',
            phase: 'started',
            name: message.name,
            callId: message.toolUseId,
          },
        ];
      }
      case 'tool_result': {
        const message = toolResultSchema.parse(input);
        return [
          {
            type: 'tool',
            phase: message.isError === true ? 'failed' : 'completed',
            name: message.toolName,
            callId: message.toolUseId,
          },
        ];
      }
      case 'error': {
        const message = errorSchema.parse(input);
        return [
          {
            type: 'error',
            code: message.errorType ?? 'sdk-error',
            message: message.message.slice(0, MAX_SUMMARY),
            retryable: false,
          },
        ];
      }
      case 'token_usage_update': {
        const usage = usageDraft(tokenUsageEventSchema.parse(input));
        return usage === null ? [] : [usage];
      }
      default:
        return [];
    }
  } catch (cause) {
    if (cause instanceof PortError) throw cause;
    throw new PortError('io', 'SDK stream event did not match its documented shape', cause);
  }
};
