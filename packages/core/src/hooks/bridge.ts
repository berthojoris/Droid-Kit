import {
  CONTINUABLE_RUN_STATUSES,
  DEFAULT_CONTINUATION_COOLDOWN_MS,
  DEFAULT_MAX_CONTINUATIONS,
  HookInputError,
  hookContinuationSchema,
  hookOutputSchema,
  hookSessionBindingSchema,
  type HookBridgeContext,
  type HookDiagnostic,
  type HookInput,
  type HookResult,
  type HookSessionBinding,
} from './types.js';
import { hookEventId, parseHookInput } from './input.js';

const CONTINUABLE = new Set<string>(CONTINUABLE_RUN_STATUSES);

const diagnostic = (code: HookDiagnostic['code'], message: string): HookDiagnostic => ({
  code,
  message,
});

const empty = (
  diagnostics: readonly HookDiagnostic[] = [],
  extras: Pick<HookResult, 'matchedRunId' | 'continuationUpdate'> = {},
): HookResult => ({
  output: {},
  diagnostics,
  ...extras,
});

const parseInput = (
  raw: string | Uint8Array,
): { readonly input: HookInput } | { readonly result: HookResult } => {
  try {
    return { input: parseHookInput(raw) };
  } catch (error) {
    if (error instanceof HookInputError) {
      const code =
        error.code === 'input-too-large' || error.code === 'invalid-json'
          ? error.code
          : 'invalid-input';
      return { result: empty([diagnostic(code, error.message)]) };
    }
    return { result: empty([diagnostic('invalid-input', 'hook input could not be parsed')]) };
  }
};

const parseBinding = (
  candidate: HookSessionBinding,
): { readonly binding: HookSessionBinding } | { readonly result: HookResult } => {
  const parsed = hookSessionBindingSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      result: empty([diagnostic('invalid-binding', 'session binding does not match the schema')]),
    };
  }
  return { binding: parsed.data };
};

/**
 * Evaluates a host hook payload against owned session state. The bridge is side-effect free except
 * for the injected atomic event ledger; every decision to continue is bounded by a per-session
 * attempt cap and cooldown. Unknown sessions, terminal runs, cancelled runs, replayed events and
 * malformed payloads are no-ops so native Droid policy remains authoritative.
 */
export const runHook = async (
  raw: string | Uint8Array,
  context: HookBridgeContext,
): Promise<HookResult> => {
  if (Number.isNaN(context.now.getTime())) {
    throw new RangeError('hook bridge clock returned an invalid date');
  }
  const parsedInput = parseInput(raw);
  if ('result' in parsedInput) return parsedInput.result;
  const input = parsedInput.input;

  if (input.hook_event_name !== 'Stop' && input.hook_event_name !== 'SubagentStop') {
    return empty();
  }
  if (input.stop_hook_active) {
    return empty([
      diagnostic('reentry-guard', 'stop_hook_active is set; refusing another continuation'),
    ]);
  }

  const candidate = context.bindings.find((binding) => binding.sessionId === input.session_id);
  if (candidate === undefined) {
    return empty([
      diagnostic('unowned-session', 'hook session does not belong to an DroidKit run'),
    ]);
  }
  const parsedBinding = parseBinding(candidate);
  if ('result' in parsedBinding) return parsedBinding.result;
  const binding = parsedBinding.binding;

  if (!CONTINUABLE.has(binding.status)) {
    return empty(
      [
        diagnostic(
          'terminal-run',
          `run ${binding.runId} is ${binding.status}; automatic continuation is disabled`,
        ),
      ],
      { matchedRunId: binding.runId },
    );
  }
  if (binding.pendingTasks === 0) {
    return empty([diagnostic('no-pending-work', `run ${binding.runId} has no pending tasks`)], {
      matchedRunId: binding.runId,
    });
  }

  const continuation = binding.continuation ?? {
    attempts: 0,
    maxAttempts: context.maxContinuations ?? DEFAULT_MAX_CONTINUATIONS,
    cooldownMs: context.cooldownMs ?? DEFAULT_CONTINUATION_COOLDOWN_MS,
  };
  const parsedContinuation = hookContinuationSchema.safeParse(continuation);
  if (!parsedContinuation.success) {
    return empty([diagnostic('invalid-binding', 'continuation state does not match the schema')], {
      matchedRunId: binding.runId,
    });
  }
  const state = parsedContinuation.data;
  if (state.attempts >= state.maxAttempts) {
    return empty(
      [
        diagnostic(
          'continuation-cap',
          `run ${binding.runId} reached its continuation cap of ${String(state.maxAttempts)}`,
        ),
      ],
      { matchedRunId: binding.runId },
    );
  }

  const nowMs = context.now.getTime();
  if (state.lastContinuationAt !== undefined) {
    const lastMs = Date.parse(state.lastContinuationAt);
    if (nowMs - lastMs < state.cooldownMs) {
      return empty(
        [
          diagnostic(
            'continuation-cooldown',
            `run ${binding.runId} is still in its continuation cooldown`,
          ),
        ],
        { matchedRunId: binding.runId },
      );
    }
  }

  const claim = {
    eventId: hookEventId(input),
    event: input.hook_event_name,
    sessionId: input.session_id,
    at: context.now.toISOString(),
  };
  let claimed: 'claimed' | 'duplicate';
  try {
    claimed = await context.ledger.claim(claim);
  } catch {
    return empty(
      [diagnostic('ledger-unavailable', 'hook event ledger is unavailable; refusing to continue')],
      { matchedRunId: binding.runId },
    );
  }
  if (claimed === 'duplicate') {
    return empty(
      [diagnostic('duplicate-event', 'hook event was already claimed; refusing to continue')],
      { matchedRunId: binding.runId },
    );
  }

  const reason =
    `Continue the active DroidKit run ${binding.runId}; ` +
    `${String(binding.pendingTasks)} task(s) remain. Keep the same scope and do not start ` +
    'unrelated work.';
  return {
    output: hookOutputSchema.parse({ decision: 'block', reason }),
    diagnostics: [],
    matchedRunId: binding.runId,
    continuationUpdate: {
      attempts: state.attempts + 1,
      lastContinuationAt: context.now.toISOString(),
    },
  };
};
