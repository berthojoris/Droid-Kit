import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CONTINUATION_COOLDOWN_MS,
  DEFAULT_MAX_CONTINUATIONS,
  HOOK_INPUT_LIMIT_BYTES,
  hookRuntimeStateSchema,
  hookSessionStatePath,
  parseHookInput,
  runHook,
  type HookBridgeContext,
  type HookEventClaim,
  type HookInput,
  type HookSessionBinding,
  type HookEventLedger,
} from '../../src/index.js';

const NOW = new Date('2026-12-24T12:00:00.000Z');
const RUN_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = 'session-owner';

const common = () => ({
  session_id: SESSION_ID,
  transcript_path: 'C:/tmp/transcript.jsonl',
  cwd: 'C:/tmp/project',
  permission_mode: 'auto-low' as const,
});

const stopInput = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...common(),
  hook_event_name: 'Stop',
  stop_hook_active: false,
  tool_execution_count: 3,
  elapsed_time: 1000,
  ...overrides,
});

const binding = (overrides: Partial<HookSessionBinding> = {}): HookSessionBinding => ({
  sessionId: SESSION_ID,
  runId: RUN_ID,
  status: 'executing',
  pendingTasks: 2,
  continuation: {
    attempts: 0,
    maxAttempts: 2,
    cooldownMs: 30_000,
  },
  ...overrides,
});

class AtomicLedger implements HookEventLedger {
  private readonly claims = new Set<string>();

  claim(claim: HookEventClaim): Promise<'claimed' | 'duplicate'> {
    // The check-and-insert is synchronous, so concurrent calls cannot both observe a free id.
    if (this.claims.has(claim.eventId)) return Promise.resolve('duplicate');
    this.claims.add(claim.eventId);
    return Promise.resolve('claimed');
  }
}

const context = (
  overrides: Partial<HookBridgeContext> = {},
  bindings: readonly HookSessionBinding[] = [binding()],
): HookBridgeContext => ({
  now: NOW,
  bindings,
  ledger: new AtomicLedger(),
  ...overrides,
});

const json = (value: unknown): string => JSON.stringify(value);

const validEvents: readonly Record<string, unknown>[] = [
  {
    ...common(),
    hook_event_name: 'PreToolUse',
    tool_name: 'Read',
    tool_input: { file_path: 'C:/tmp/file.txt' },
  },
  {
    ...common(),
    hook_event_name: 'PostToolUse',
    tool_name: 'Read',
    tool_input: {},
    tool_response: null,
  },
  { ...common(), hook_event_name: 'UserPromptSubmit', prompt: 'hello' },
  {
    ...common(),
    hook_event_name: 'Notification',
    message: 'waiting',
    notification_type: 'idle_prompt',
  },
  stopInput(),
  {
    ...common(),
    hook_event_name: 'SubagentStop',
    stop_hook_active: false,
    tool_execution_count: 1,
    elapsed_time: 100,
    calling_session_id: 'parent-session',
  },
  {
    ...common(),
    hook_event_name: 'PreCompact',
    trigger: 'manual',
    message_count: 4,
  },
  { ...common(), hook_event_name: 'SessionStart', source: 'startup' },
  {
    ...common(),
    hook_event_name: 'SessionEnd',
    reason: 'other',
    session_duration_ms: 1000,
    message_count: 2,
  },
];

describe('hook input boundary', () => {
  it('accepts every documented event shape', () => {
    expect(validEvents).toHaveLength(9);
    for (const event of validEvents) {
      expect(parseHookInput(json(event)).hook_event_name).toBe(event['hook_event_name']);
    }
  });

  it('rejects malformed JSON, unknown fields, missing fields and oversized input', () => {
    expect(() => parseHookInput('{')).toThrow('not valid JSON');
    expect(() => parseHookInput(json({ ...stopInput(), extra: true }))).toThrow(
      'does not match a supported event',
    );
    expect(() =>
      parseHookInput(json({ ...common(), hook_event_name: 'Stop', stop_hook_active: false })),
    ).toThrow('does not match a supported event');
    expect(() => parseHookInput('a'.repeat(HOOK_INPUT_LIMIT_BYTES + 1))).toThrow(
      'exceeds 1048576 bytes',
    );
    expect(() => parseHookInput(Buffer.from([0xff, 0xfe]))).toThrow('not valid UTF-8');
  });
});

describe('hook state boundary', () => {
  it('hashes the session id into a contained project path', () => {
    const statePath = hookSessionStatePath(process.cwd(), '../../outside');
    expect(statePath).toContain(`${path.sep}.omd${path.sep}hooks${path.sep}sessions`);
    expect(statePath).not.toContain('outside');
    expect(statePath.startsWith(`${path.resolve(process.cwd())}${path.sep}`)).toBe(true);
    expect(statePath.endsWith('.json')).toBe(true);
    expect(() => hookSessionStatePath('relative/project', 'session')).toThrow(
      'must be an absolute path',
    );
  });

  it('validates the persisted hook state and rejects extensions', () => {
    const state = {
      schemaVersion: 1,
      sessionId: SESSION_ID,
      runId: RUN_ID,
      status: 'executing',
      pendingTasks: 1,
      cancelled: false,
      continuation: { attempts: 0, maxAttempts: 1, cooldownMs: 0 },
    };
    expect(hookRuntimeStateSchema.safeParse(state).success).toBe(true);
    expect(hookRuntimeStateSchema.safeParse({ ...state, extra: true }).success).toBe(false);
    expect(
      hookRuntimeStateSchema.safeParse({
        ...state,
        continuation: { attempts: 0, maxAttempts: 1 },
      }).success,
    ).toBe(false);
  });
});

describe('hook bridge', () => {
  it('continues an owned active run once and returns the state the caller must persist', async () => {
    const ledger = new AtomicLedger();
    const result = await runHook(json(stopInput()), context({ ledger }));
    expect(result.matchedRunId).toBe(RUN_ID);
    expect(result.output.decision).toBe('block');
    expect(result.output.reason).toContain('2 task(s) remain');
    expect(result.continuationUpdate).toEqual({
      attempts: 1,
      lastContinuationAt: NOW.toISOString(),
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('does not continue a foreign session, an inactive run or a run with no pending work', async () => {
    const foreign = await runHook(
      json(stopInput({ session_id: 'someone-else' })),
      context({ ledger: new AtomicLedger() }),
    );
    expect(foreign.output).toEqual({});
    expect(foreign.diagnostics.map((entry) => entry.code)).toEqual(['unowned-session']);

    for (const status of [
      'created',
      'blocked',
      'failed',
      'cancelling',
      'cancelled',
      'completed',
    ] as const) {
      const result = await runHook(
        json(stopInput()),
        context({ ledger: new AtomicLedger() }, [binding({ status })]),
      );
      expect(result.output).toEqual({});
      expect(result.diagnostics.map((entry) => entry.code)).toEqual(['terminal-run']);
    }

    const noWork = await runHook(
      json(stopInput()),
      context({ ledger: new AtomicLedger() }, [binding({ pendingTasks: 0 })]),
    );
    expect(noWork.output).toEqual({});
    expect(noWork.diagnostics.map((entry) => entry.code)).toEqual(['no-pending-work']);
  });

  it('refuses re-entry before touching the event ledger', async () => {
    let claims = 0;
    const result = await runHook(
      json(stopInput({ stop_hook_active: true })),
      context({
        ledger: {
          claim: () => {
            claims += 1;
            return Promise.resolve('claimed');
          },
        },
      }),
    );
    expect(result.output).toEqual({});
    expect(result.diagnostics.map((entry) => entry.code)).toEqual(['reentry-guard']);
    expect(claims).toBe(0);
  });

  it('enforces the attempt cap and cooldown using persisted continuation state', async () => {
    const capped = await runHook(
      json(stopInput()),
      context({ ledger: new AtomicLedger() }, [
        binding({
          continuation: { attempts: DEFAULT_MAX_CONTINUATIONS, maxAttempts: 2, cooldownMs: 0 },
        }),
      ]),
    );
    expect(capped.output).toEqual({});
    expect(capped.diagnostics.map((entry) => entry.code)).toEqual(['continuation-cap']);

    const cooling = await runHook(
      json(stopInput()),
      context({ ledger: new AtomicLedger() }, [
        binding({
          continuation: {
            attempts: 1,
            maxAttempts: 2,
            cooldownMs: DEFAULT_CONTINUATION_COOLDOWN_MS,
            lastContinuationAt: new Date(NOW.getTime() - 1000).toISOString(),
          },
        }),
      ]),
    );
    expect(cooling.output).toEqual({});
    expect(cooling.diagnostics.map((entry) => entry.code)).toEqual(['continuation-cooldown']);

    const expired = await runHook(
      json(stopInput()),
      context({ ledger: new AtomicLedger() }, [
        binding({
          continuation: {
            attempts: 1,
            maxAttempts: 2,
            cooldownMs: DEFAULT_CONTINUATION_COOLDOWN_MS,
            lastContinuationAt: new Date(NOW.getTime() - 31_000).toISOString(),
          },
        }),
      ]),
    );
    expect(expired.output.decision).toBe('block');
    expect(expired.continuationUpdate?.attempts).toBe(2);
  });

  it('allows only one of two concurrent deliveries to continue', async () => {
    const ctx = context({ ledger: new AtomicLedger() });
    const [first, second] = await Promise.all([
      runHook(json(stopInput()), ctx),
      runHook(json(stopInput()), ctx),
    ]);
    const decisions = [first.output.decision, second.output.decision].filter(Boolean);
    expect(decisions).toEqual(['block']);
    const diagnostics = [...first.diagnostics, ...second.diagnostics].map((entry) => entry.code);
    expect(diagnostics).toEqual(['duplicate-event']);
  });

  it('treats a replayed Stop event as a duplicate, not a second continuation', async () => {
    const ledger = new AtomicLedger();
    const ctx = context({ ledger }, [
      binding({
        continuation: {
          attempts: 1,
          maxAttempts: 2,
          cooldownMs: 0,
          lastContinuationAt: NOW.toISOString(),
        },
      }),
    ]);
    await runHook(json(stopInput()), ctx);
    const replay = await runHook(json(stopInput()), ctx);
    expect(replay.output).toEqual({});
    expect(replay.diagnostics.map((entry) => entry.code)).toEqual(['duplicate-event']);
  });

  it('does not continue when binding validation or the ledger fails', async () => {
    const invalid = await runHook(
      json(stopInput()),
      context({ ledger: new AtomicLedger() }, [
        { ...binding(), status: 'not-a-status' } as unknown as HookSessionBinding,
      ]),
    );
    expect(invalid.output).toEqual({});
    expect(invalid.diagnostics.map((entry) => entry.code)).toEqual(['invalid-binding']);

    const unavailable = await runHook(
      json(stopInput()),
      context({
        ledger: {
          claim: () => Promise.reject(new Error('disk unavailable')),
        },
      }),
    );
    expect(unavailable.output).toEqual({});
    expect(unavailable.diagnostics.map((entry) => entry.code)).toEqual(['ledger-unavailable']);
  });

  it('leaves non-Stop events and malformed payloads as safe no-ops with diagnostics', async () => {
    const prompt = validEvents[2] as HookInput;
    const noOp = await runHook(json(prompt), context({ ledger: new AtomicLedger() }));
    expect(noOp).toEqual({ output: {}, diagnostics: [] });

    const malformed = await runHook('{', context({ ledger: new AtomicLedger() }));
    expect(malformed.output).toEqual({});
    expect(malformed.diagnostics.map((entry) => entry.code)).toEqual(['invalid-json']);

    const oversized = await runHook(
      Buffer.alloc(HOOK_INPUT_LIMIT_BYTES + 1, 0x61),
      context({ ledger: new AtomicLedger() }),
    );
    expect(oversized.output).toEqual({});
    expect(oversized.diagnostics.map((entry) => entry.code)).toEqual(['input-too-large']);
  });

  it('uses the subagent calling session only as context, not as an ownership shortcut', async () => {
    const payload = json({
      ...stopInput(),
      hook_event_name: 'SubagentStop',
      calling_session_id: 'parent-session',
    });
    const owned = await runHook(payload, context({ ledger: new AtomicLedger() }));
    expect(owned.output.decision).toBe('block');

    const foreign = await runHook(
      json({
        ...stopInput({ session_id: 'child-session' }),
        hook_event_name: 'SubagentStop',
        calling_session_id: 'parent-session',
      }),
      context({ ledger: new AtomicLedger() }),
    );
    expect(foreign.output).toEqual({});
    expect(foreign.diagnostics.map((entry) => entry.code)).toEqual(['unowned-session']);
  });

  it('rejects an invalid clock and keeps diagnostics free of payload text', async () => {
    await expect(
      runHook(json(stopInput()), context({ now: new Date('not-a-date') })),
    ).rejects.toThrow('hook bridge clock returned an invalid date');

    const malformed = await runHook(
      JSON.stringify({ ...stopInput({ prompt: 'private prompt text' }), unknown: 'private' }),
      context({ ledger: new AtomicLedger() }),
    );
    expect(JSON.stringify(malformed)).not.toContain('private');
  });
});
