import { describe, expect, it } from 'vitest';

import { mapSdkStreamMessage } from '../../src/sdk/mapper.js';

describe('mapSdkStreamMessage', () => {
  it('maps assistant, tool and usage messages', () => {
    expect(mapSdkStreamMessage({ type: 'assistant', text: 'hello', turnId: 't' })).toEqual([
      { type: 'message', role: 'assistant', text: 'hello' },
    ]);
    expect(
      mapSdkStreamMessage({
        type: 'tool_call',
        name: 'Read',
        toolUseId: 'call-1',
        input: { file_path: 'x' },
      }),
    ).toEqual([{ type: 'tool', phase: 'started', name: 'Read', callId: 'call-1' }]);
    expect(
      mapSdkStreamMessage({
        type: 'tool_result',
        toolName: 'Read',
        toolUseId: 'call-1',
        isError: true,
      }),
    ).toEqual([{ type: 'tool', phase: 'failed', name: 'Read', callId: 'call-1' }]);
    expect(
      mapSdkStreamMessage({ type: 'token_usage_update', inputTokens: 9, outputTokens: 4 }),
    ).toEqual([{ type: 'usage', inputTokens: 9, outputTokens: 4, costKnown: false }]);
  });

  it('maps every result outcome and its token usage without claiming a known cost', () => {
    expect(
      mapSdkStreamMessage({
        type: 'result',
        success: true,
        subtype: 'success',
        text: 'done',
        tokenUsage: { inputTokens: 1, outputTokens: 2 },
      }),
    ).toEqual([
      { type: 'usage', inputTokens: 1, outputTokens: 2, costKnown: false },
      { type: 'result', status: 'pass', summary: 'done' },
    ]);
    expect(
      mapSdkStreamMessage({
        type: 'result',
        success: false,
        subtype: 'interrupted',
        interrupted: true,
        text: 'stopped',
        tokenUsage: null,
      }),
    ).toEqual([{ type: 'result', status: 'fail', summary: 'stopped' }]);
    expect(
      mapSdkStreamMessage({ type: 'result', success: false, subtype: 'error_during_execution' }),
    ).toEqual([{ type: 'result', status: 'fail' }]);
  });

  it('maps an SDK error and ignores unknown event types', () => {
    expect(
      mapSdkStreamMessage({ type: 'error', message: 'boom', errorType: 'rate_limit' }),
    ).toEqual([{ type: 'error', code: 'rate_limit', message: 'boom', retryable: false }]);
    expect(mapSdkStreamMessage({ type: 'working_state_changed', state: 'working' })).toEqual([]);
    expect(mapSdkStreamMessage({ type: 'assistant_text_delta', text: 'partial' })).toEqual([]);
  });

  it('fails closed for a known type with an invalid payload and tolerates extra fields', () => {
    expect(() => mapSdkStreamMessage({ type: 'assistant', text: 42 })).toThrow(
      /did not match its documented shape/,
    );
    expect(() => mapSdkStreamMessage({ type: 'tool_call', name: '', toolUseId: 'call' })).toThrow(
      /did not match its documented shape/,
    );
    expect(
      mapSdkStreamMessage({
        type: 'assistant',
        text: 'ok',
        message: { id: 'm', role: 'assistant', content: [] },
      }),
    ).toEqual([{ type: 'message', role: 'assistant', text: 'ok' }]);
  });

  it('truncates long summaries and error messages to the engine boundary', () => {
    const result = mapSdkStreamMessage({
      type: 'result',
      success: true,
      subtype: 'success',
      text: 'x'.repeat(5_000),
    });
    expect(result[0]).toMatchObject({ type: 'result', status: 'pass' });
    expect(result[0]?.type === 'result' ? result[0].summary?.length : 0).toBe(4_096);

    const error = mapSdkStreamMessage({
      type: 'error',
      message: 'e'.repeat(5_000),
      errorType: 'other',
    });
    expect(error[0]).toMatchObject({ type: 'error', code: 'other' });
    expect(error[0]?.type === 'error' ? error[0].message.length : 0).toBe(4_096);
  });
});
