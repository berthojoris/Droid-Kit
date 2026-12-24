# T019 — Native hook bridge

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0, Droid CLI 1.41.0).
Owner: leader.
Scope: `packages/core/src/hooks/`, `packages/core/src/plugin/hook-runtime.ts`,
`packages/core/test/hooks/`, `tests/e2e/hook-runtime.test.ts`, generated `hooks/omd-hook.mjs`.

## What was implemented

- Added strict Zod schemas for all nine documented Droid hook events. Parsing rejects malformed
  JSON, invalid UTF-8, unknown fields, missing event fields and input over 1 MiB. Diagnostics
  contain field paths and issue codes only; prompt text, tool arguments and transcript content are
  never echoed.
- Added a pure `runHook` bridge with exact session correlation. It only continues a `Stop` or
  `SubagentStop` when the host session id matches an owned active run binding, work remains, the
  attempt cap is not reached, and the cooldown has expired. Foreign sessions, terminal runs,
  cancelled runs, missing work and `stop_hook_active: true` are no-ops.
- Added an injected `HookEventLedger` contract for atomic first-writer-wins event claims. A
  replayed or concurrently delivered event returns `duplicate` for every caller except one.
- Added `hookRuntimeStateSchema` and `hookSessionStatePath`. The binding lives at
  `.omd/hooks/sessions/<sha256(session_id)>.json`; the host-provided session id never becomes a
  path segment.
- Replaced the generated hook placeholder with a dependency-free `.mjs` runtime. It:
  - drains stdin while retaining at most 1 MiB;
  - validates only `Stop` and `SubagentStop` payloads and emits no decision for other events;
  - reads and revalidates the exact-session binding, then claims the event under a `.seen/`
    directory using `wx` creation;
  - serialises state updates with a short lock directory, increments `attempts`, writes atomically
    with fsync and only then prints `{"decision":"block","reason":...}`;
  - treats every missing, malformed, foreign, cancelled, capped, cooldown or failed-claim path as a
    no-op.
- Documented the binding and the fail-closed behavior in `docs/ARCHITECTURE.md`.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| Event schemas | Every documented event shape parses in `hook input boundary`; malformed, missing and unknown-field payloads are rejected |
| Session correlation | Owned sessions use exact `session_id`; a foreign session, a child session with only a parent id, and a mismatched state file are all no-ops |
| Bounded continuation | Cap, cooldown, pending-work, terminal-state and re-entry checks are covered in core and in the spawned runtime; live probe stopped at `attempts: 1, maxAttempts: 1` |
| No unowned side effects | Missing state creates no directories or output; malformed state is byte-preserved; the runtime only writes under a matching session's hook state directory |
| Malformed hooks | Invalid JSON, invalid UTF-8, oversized input, unrelated events and invalid persisted states are no-ops with no decision |
| Re-entry | `stop_hook_active: true` returns no output before touching the ledger or state |
| Concurrent hooks | `runHook` concurrent calls produce exactly one block; two simultaneous runtime processes produce exactly one block and one attempt; the atomic `.seen/` claim is exercised |
| User stop | T004 captured Esc producing no `Stop` and no relaunch; the bridge only acts on `Stop`/`SubagentStop` and refuses a cancelled binding. A live active-workflow Esc probe was not rerun; T036 owns the cancellation state transition |
| No fabricated events | Only the nine documented events are schema-supported; no `PostCompact`, `SubagentStart`, prompt/agent/http hook types or unsafe flag is introduced |

Targeted verification:

```text
pnpm exec vitest run packages/core/test/hooks tests/e2e/hook-runtime.test.ts
Test Files  2 passed (2)
Tests       21 passed (21)
```

Live packaged-plugin smoke: [`live-continuation.txt`](live-continuation.txt). The generated hook
incremented one real Stop continuation against a throwaway project and then stopped at the cap.
Final state: [`live-state-after.json`](live-state-after.json). No source files were changed by the
live turn.

Artifact digests (SHA-256):

```text
77d25e93e298de1736fc35b9d2661479cd2af40df137c025c85115c93c2825c7  live-continuation.txt
c6de7add8580c886bc01f3c8a2c691dada40ae379abd80f83c925eb537e72908  live-state-after.json
```

Repository gates (T019 final):

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (48 files, 537 tests)
pnpm build          exit 0  (regenerated 28 plugin files, no content drift)
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

## Limitations

- Real `SubagentStop` and `Notification` payloads are still uncaptured: T004 is blocked because the
  native `Task` tool is policy-blocked at low and medium autonomy and no notification was emitted.
  The schemas follow the official field reference; the runtime uses the same exact-session Stop
  path for `SubagentStop` but no live SubagentStop is claimed.
- The workflow runtime does not yet write the binding in normal operation. The live probe seeded
  the documented state file manually; T029/T032 must connect session/run creation to this file.
- Other hook events are intentionally no-ops. `UserPromptSubmit` activation, `SessionStart`
  context, `PreCompact` pointers, `SessionEnd` cleanup and opt-in notifications belong to later
  workflow tasks.
- A process crash after the atomic event claim but before the block output loses one continuation.
  A crash while holding the lock directory leaves a stale lock until manual cleanup; both paths
  fail closed rather than loop.
- The bridge is not a security authority. Native Droid permission and organization policy remain
  authoritative; the hook never grants tools or relaxes native restrictions.
- Only Windows 11 executed. Linux/macOS hook execution remains T059.
