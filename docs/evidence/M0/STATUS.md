# M0 gate status

Status: NOT PASSED IN FULL. T001, T002, T005, and T006 are VERIFIED. T003 and T004 are BLOCKED.

| Task | Status | Evidence |
|---|---|---|
| T001 Discovery & version pin | VERIFIED | `docs/evidence/T001/`, `compatibility.json` |
| T002 Native plugin POC | VERIFIED | `docs/evidence/T002/` |
| T003 SDK POC | BLOCKED | `docs/evidence/T003/` |
| T004 Hook and OS POC | BLOCKED | `docs/evidence/T004/` |
| T005 Source & license | VERIFIED | `docs/evidence/T005/` |
| T006 Scaffold | VERIFIED | `docs/evidence/T006/`; commit `2ecaaca` |

## Why T003 is blocked

The SDK compiles and its API contract is recorded, but a live SDK session requires
`FACTORY_API_KEY`. The SDK does not reuse the `droid login` session. No key is present in the
environment, and no credential was extracted or searched for. The live probe fails with
`AuthenticationError`; see `docs/evidence/T003/sdk-live.txt`.

This is a hard gate for the SDK backend. The exec backend is proven by the T002 live run and does
not have this blocker.

## Why T004 is incomplete

Captured events: `SessionStart` (startup, resume, compact), `UserPromptSubmit`, `PreToolUse`,
`PostToolUse`, `Stop`, `PreCompact` (manual), `SessionEnd` (`other`, `prompt_input_exit`), and user
cancellation (Esc produced no `Stop` and no relaunch).

Missing: real `SubagentStop` (the native `Task` tool is blocked by policy at low and medium
autonomy), automatic `PreCompact`, `Notification`, and Linux/macOS plugin-root verification. See
`docs/evidence/T004/`.

## Decision

Work that depends only on T001/T005 may proceed (for example T006 scaffold and T007 domain
schemas). No claim of M0 completion or full SDK compatibility is made. The SDK adapter (T015) and
SDK worker lane (T032) remain blocked until a live SDK session succeeds. The `exec` backend is the
only proven engine path.

T007 (domain schemas) is in progress; it is an M1 task and does not close the M0 gate.

## Safe next action

Provide `FACTORY_API_KEY` through the environment or an approved secret store, then run:

```
node spikes/sdk-probe/run-probe.mjs
```

Do not commit the key. Do not substitute a key from another machine or account.
