# T016 — Exec adapter

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).
Owner: leader.
Scope: `packages/droid-adapter/src/exec/`, `packages/droid-adapter/test/exec/`,
`packages/droid-adapter/test/fixtures/`, `packages/core/src/platform/process.ts`,
`packages/core/test/platform/line-process.test.ts`.

## What was implemented

- Added `startLineProcess` to the reviewed platform layer: argv-only spawn (`shell: false`),
  allowlisted environment, newline framing with CRLF and final-partial-line support, stdin line
  writes, per-line and stderr byte caps, slow-consumer backpressure, timeout, abort, and tracked
  child termination. Tests spawn real Node children; no shell is involved.
- Added `buildExecArgv` for one-shot `droid exec` and JSON-RPC mode. Values stay separate argv
  entries, values that look like flags are rejected, tool names containing commas are rejected,
  prompt references are resolved to absolute paths, and `--skip-permissions-unsafe` is never
  emitted.
- Added Zod parsers for the documented `droid exec -o json` result and the newline-delimited
  JSON-RPC envelope (`request`, `response`, `notification`), including `factoryApiVersion`.
  Malformed JSON, a missing discriminator, an empty result and a truncated result all fail closed.
- Added `RpcChannel`: request ids and timeouts, notification dispatch, server request handling,
  and deterministic defaults for `droid.request_permission` (`cancel`) and `droid.ask_user`
  (`{cancelled: true}`). Unknown server methods receive `-32601`.
- Added `DroidExecEngine implements EnginePort`:
  - `discover` runs `droid --version` with the platform runner and returns the capability report.
  - `start` and one-shot session setup use the documented `droid.initialize_session` parameters:
    `machineId`, `cwd`, `sessionOriginHint: "cli_exec"`, plus model, autonomy, effort and
    restricted tool ids.
  - `resume` uses `droid.load_session` and then `droid.update_session_settings`; the returned
    session id must match the requested id or the call fails with `state-conflict`.
  - Prompt files are resolved inside the agent cwd with `realPathInside`, read with a one MiB cap,
    and sent with `droid.add_user_message`.
  - `events` maps notifications to the shared `EngineEvent` union. A turn is `pass` only after
    `agent_turn_completed` with `reason: "completed"`; cancellation, protocol failure, process exit
    before a result, and timeout produce an explicit fail or unknown result, never a false pass.
  - `interrupt` sends `droid.interrupt_session` and closes the transport.
- Added a real child-process JSON-RPC fixture and integration tests for negotiation, settings,
  permissions, malformed input, early exit, interruption, resume and request timeout.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| Safe argv | `buildExecArgv` tests cover flag-injection rejection, comma tool rejection, no unsafe flag, one-shot and JSON-RPC vectors; `startLineProcess` tests prove argv-only spawn and line framing |
| JSON stdout | `parseExecJsonResult` accepts the documented result and rejects empty, malformed, truncated and schema-invalid output |
| JSON-RPC negotiation | `negotiates a JSON-RPC session, maps the turn and ends with a pass`; `never escalates an explicit off autonomy or drops scoped tools`; `resumes through load_session and marks the session as resumed` |
| Session resume | `load_session` path above; mismatched session ids are rejected in `handshake` |
| Exit codes | `reports an unknown result when the process exits before the turn completes`; `interrupts a held session and reports a failed turn` |
| Malformed/truncated/timeout result handled | `surfaces a protocol error and an unknown result instead of a false pass`; parser truncation test; `times out a JSON-RPC request and does not report success` |
| Permission boundary | `cancels permission requests by default and never grants a tool`; the fixture records the selected option from the real server request |
| SDK parity where supported | Both adapters implement the same `EnginePort` and `EngineEvent` discriminated union from T014. Direct SDK/exec parity is not observable until T015 exists; this is recorded as a limitation, not claimed as a live result. |

Targeted verification:

```text
pnpm exec vitest run packages/droid-adapter/test packages/core/test/platform/line-process.test.ts
Test Files  5 passed (5)
Tests       30 passed (30)
```

Repository gates:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (38 files, 447 tests)
pnpm build          exit 0
```

## Limitations

- The tests use a local Node JSON-RPC fixture, not a live Droid account. This proves framing,
  process handling and mapping; it does not prove model output or billing behaviour.
- T015 does not exist yet, so SDK-versus-exec parity is only at the shared port/event contract.
  A live SDK smoke remains blocked by T003 (`FACTORY_API_KEY`).
- Only the JSON-RPC engine path is wired through `EnginePort`; one-shot `-o json` argv and parsing
  are implemented and tested, but the runtime uses JSON-RPC for streamed turns.
- `droid.ask_user` is always auto-cancelled. A host-initiated question needs a product-level
  prompt bridge, which is outside this adapter task.
- Only Windows 11 executed. Linux/macOS process-tree termination and framing remain in the T059
  matrix.
