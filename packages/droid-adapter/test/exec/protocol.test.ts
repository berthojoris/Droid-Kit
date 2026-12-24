import { describe, expect, it } from 'vitest';

import {
  RpcEventMapper,
  RpcProtocolError,
  StreamEventMapper,
  encodeRpcRequest,
  extractSessionNotification,
  parseExecJsonResult,
  parseRpcInbound,
  sessionNotificationEnvelopeSchema,
} from '../../src/exec/protocol.js';

describe('exec JSON result parsing', () => {
  it('parses the documented result object', () => {
    const result = parseExecJsonResult(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'done',
        session_id: 'sess_1',
        usage: { input_tokens: 10, output_tokens: 4, factory_credits: 0.5 },
      }),
    );

    expect(result.result).toBe('done');
    expect(result.usage?.input_tokens).toBe(10);
  });

  it('rejects empty, malformed and truncated output', () => {
    expect(() => parseExecJsonResult('')).toThrow(RpcProtocolError);
    expect(() => parseExecJsonResult('not json')).toThrow(/valid JSON/);
    expect(() => parseExecJsonResult('{"type":"result","result":"cut')).toThrow(/valid JSON/);
    expect(() => parseExecJsonResult('{"type":"message"}')).toThrow(/result schema/);
  });
});

describe('RPC framing', () => {
  it('encodes requests with the documented discriminator and version', () => {
    const encoded = encodeRpcRequest('1', 'droid.initialize_session', { cwd: 'C:\\repo' });
    expect(encoded).toContain('"factoryApiVersion":"1.0.0"');
    expect(encoded).toContain('"type":"request"');

    const parsed = parseRpcInbound(encoded);
    expect(parsed.type).toBe('request');
    if (parsed.type === 'request') {
      expect(parsed.method).toBe('droid.initialize_session');
      expect(parsed.id).toBe('1');
    }
  });

  it('parses notifications and extracts the session notification payload', () => {
    const parsed = parseRpcInbound(
      JSON.stringify({
        jsonrpc: '2.0',
        type: 'notification',
        method: 'droid.session_notification',
        params: { notification: { type: 'agent_turn_completed', reason: 'completed' } },
      }),
    );
    expect(parsed.type).toBe('notification');
    if (parsed.type === 'notification') {
      expect(extractSessionNotification(parsed)).toEqual({
        type: 'agent_turn_completed',
        reason: 'completed',
      });
    }
  });

  it('rejects malformed lines and bounds the notification envelope', () => {
    expect(() => parseRpcInbound('{')).toThrow(/valid JSON/);
    expect(() => parseRpcInbound('{"jsonrpc":"2.0","type":"other"}')).toThrow(/does not match/);
    expect(sessionNotificationEnvelopeSchema.safeParse({ notification: {} }).success).toBe(false);
  });
});

describe('StreamEventMapper', () => {
  it('maps system, message, tool and completion events', () => {
    const mapper = new StreamEventMapper();
    expect(mapper.map({ type: 'system', subtype: 'init' })).toEqual([
      { type: 'session', status: 'started', detail: 'exec stream opened' },
    ]);
    expect(mapper.map({ type: 'system' })).toEqual([]);
    expect(
      mapper.map({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'first' }],
      }),
    ).toEqual([{ type: 'message', role: 'assistant', text: 'first' }]);
    expect(mapper.map({ type: 'tool_call', toolUse: { id: 'tool-1', name: 'Read' } })).toEqual([
      { type: 'tool', phase: 'started', name: 'Read', callId: 'tool-1' },
    ]);
    expect(mapper.map({ type: 'tool_result', toolUseId: 'tool-1', isError: false })).toEqual([
      { type: 'tool', phase: 'completed', name: 'Tool', callId: 'tool-1' },
    ]);
    expect(
      mapper.map({
        type: 'completion',
        is_error: false,
        result: 'done',
        usage: { input_tokens: 9, output_tokens: 3 },
      }),
    ).toEqual([
      { type: 'usage', costKnown: false, inputTokens: 9, outputTokens: 3 },
      { type: 'result', status: 'pass', summary: 'done' },
    ]);
  });

  it('joins assistant deltas once and records tool failures', () => {
    const mapper = new StreamEventMapper();
    expect(mapper.map({ type: 'assistant_text_delta', messageId: 'm1', textDelta: 'a' })).toEqual(
      [],
    );
    expect(mapper.map({ type: 'assistant_text_delta', messageId: 'm1', textDelta: 'b' })).toEqual(
      [],
    );
    expect(mapper.map({ type: 'assistant_text_complete', messageId: 'm1' })).toEqual([
      { type: 'message', role: 'assistant', text: 'ab' },
    ]);
    expect(mapper.map({ type: 'assistant_text_complete', messageId: 'm1' })).toEqual([]);
    expect(mapper.map({ type: 'tool_result', toolUseId: 'tool-2', isError: true })).toEqual([
      {
        type: 'tool',
        phase: 'failed',
        name: 'Tool',
        callId: 'tool-2',
        detail: 'tool reported an error',
      },
    ]);
  });
});

describe('RpcEventMapper', () => {
  it('maps messages, tools and a completed turn with usage', () => {
    const mapper = new RpcEventMapper();
    expect(
      mapper.map({
        type: 'create_message',
        message: {
          id: 'm1',
          role: 'assistant',
          content: [{ type: 'text', text: 'hello' }],
        },
      }),
    ).toEqual([{ type: 'message', role: 'assistant', text: 'hello' }]);
    expect(mapper.map({ type: 'tool_call', toolUse: { id: 'tool-1', name: 'Bash' } })).toEqual([
      { type: 'tool', phase: 'started', name: 'Bash', callId: 'tool-1' },
    ]);
    expect(mapper.map({ type: 'tool_result', toolUseId: 'tool-1', isError: false })).toEqual([
      { type: 'tool', phase: 'completed', name: 'Bash', callId: 'tool-1' },
    ]);
    expect(
      mapper.map({
        type: 'agent_turn_completed',
        reason: 'completed',
        tokenUsage: { inputTokens: 12, outputTokens: 5 },
      }),
    ).toEqual([
      { type: 'usage', costKnown: false, inputTokens: 12, outputTokens: 5 },
      { type: 'result', status: 'pass', summary: 'exec turn completed' },
    ]);
  });

  it('maps failures, errors and unknown notification types', () => {
    const mapper = new RpcEventMapper();
    expect(mapper.map({ type: 'agent_turn_completed', reason: 'model_error' })).toEqual([
      { type: 'result', status: 'unknown', summary: 'exec turn model_error' },
    ]);
    expect(mapper.map({ type: 'error', message: 'bad', errorType: 'model' })).toEqual([
      { type: 'error', code: 'model', message: 'bad', retryable: false },
    ]);
    expect(mapper.map({ type: 'unknown_notification' })).toEqual([]);
    expect(mapper.map(null)).toEqual([]);
  });
});
