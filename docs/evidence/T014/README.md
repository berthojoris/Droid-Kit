# T014 — Facade ports and deterministic fakes

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).
Owner: leader
Scope: `packages/core/src/ports/`, `packages/core/src/testing/`, `packages/core/test/ports/`,
`tests/contract/dependency-graph.test.ts`

## What was implemented

- Added framework-free ports for the engine, state, validator, Git, notification and clock
  boundaries. The engine port covers capability discovery, start, resume, normalized event
  streaming and interrupt; the state port covers reads and expected-revision appends; the
  validator, Git and notification ports expose the operations the runtime needs without importing
  an SDK, CLI or platform module.
- Port payloads are parsed at the boundary with Zod schemas: agent specs, run contexts, validator
  commands, worktree requests, commit and diff requests, notification events, capability reports
  and the normalized engine event union (`session`, `message`, `tool`, `usage`, `error`, `result`).
- All port failures use one typed `PortError` with stable codes (`invalid-input`, `aborted`,
  `unknown-session`, `state-conflict`, `capability-unavailable`, `git-conflict`,
  `notification-disabled`, `io`).
- Added deterministic fakes: `ManualClock`, a scriptable `FakeEngine`, an expected-revision
  `FakeState`, a clock-driven `FakeValidator`, an in-memory `FakeGit` with worktree ownership and
  expected-head conflicts, and a disabled-by-default `FakeNotifier`.
- Port entry points defer validation through `settle`, so a caller always observes a rejected
  promise instead of a synchronous throw. The fakes never invoke a model, command or network.
- Added a contract test that scans package imports and rejects:
  - `@omd/core` importing the Droid SDK, adapters, CLI, MCP or itself;
  - relative imports escaping a package;
  - `node:child_process` outside the reviewed platform process runner.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| Engine, State, Validator, Git, Clock and notification ports exist | `packages/core/src/ports/`; exported through `@omd/core` and the `@omd/core/testing` subpath |
| Fake implementations exist | `packages/core/src/testing/`; six fakes exported through `@omd/core/testing` |
| Dependency graph enforced | `has no forbidden package, SDK, child-process or escaping imports`; synthetic violation test expects five findings |
| Tests use fake clock/engine | `streams deterministic normalized events and a terminal result`; `honours interruption and cancellation`; `uses the injected clock and returns schema-valid evidence`; `is disabled by default and records only enabled deliveries` |

Targeted verification:

```text
pnpm exec vitest run packages/core/test/ports tests/contract/dependency-graph.test.ts
Test Files  2 passed (2)
Tests      11 passed (11)
```

Repository gates:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (33 files, 416 tests)
pnpm build          exit 0
```

## Limitations

- These are contract doubles, not evidence of live Droid compatibility. The SDK adapter belongs to
  T015, the exec adapter to T016, and authorized live smoke remains blocked by T003.
- The fakes model lifecycle and conflict rules; they do not reproduce token usage, SDK transport
  errors or real process behaviour.
- Notification delivery is disabled by default by design; enabling it in a fake only records
  events and never contacts an external service.
- Windows was the executed host. POSIX and macOS execution remain covered by the T059 matrix.
