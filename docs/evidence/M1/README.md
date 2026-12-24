# M1 — Foundation exit gate

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0), with the M0 discovery blockers
below still recorded.
Scope: T006–T014, `packages/core/`, repository test and CI scaffolding.

## Deliverables

| Task | Evidence |
| --- | --- |
| T006 scaffold, pinned toolchain, CI | `docs/evidence/T006/` |
| T007 domain schemas and migration | `docs/evidence/T007/` |
| T008 journal, snapshot, replay and quarantine | `docs/evidence/T008/` |
| T009 run lock, leases, fencing and heartbeat | `docs/evidence/T009/` |
| T010 policy, budgets and failure classification | `docs/evidence/T010/` |
| T011 paths, atomic writes and process runner | `docs/evidence/T011/` |
| T012 layered config and model routing | `docs/evidence/T012/` |
| T013 evidence registry and reviewer receipts | `docs/evidence/T013/` |
| T014 facade ports and deterministic fakes | `docs/evidence/T014/` |

## Exit-gate evidence

| PLAN.md gate | Verification |
| --- | --- |
| Unit tests | 34 files / 418 tests pass; targeted suites cover domain, state, evidence, policy, routing, platform and ports |
| Property tests | `packages/core/test/domain/properties.test.ts`: 200 seeded runs for canonical JSON key-order invariance and digest stability, 100 seeded runs for generated dependency chains and a rejected back edge (`fast-check` 5.0.1) |
| Crash reproduction | T008: crash after append, crash before append, torn append indeterminate handling, truncated final line, schema-invalid tail and full-file corruption; quarantine preserves the corrupt bytes and rebuilds only the valid prefix |
| Lock fences | T009: ten-way fake race and six-way real-filesystem stale takeover each produce one winner; stale dead-owner recovery, live/unknown refusal, PID reuse, guard recovery and corrupt-record fail-closed paths pass; the real-filesystem race passed 20 consecutive runs |
| Deterministic boundaries | T014: fake clock, engine, state, validator, Git and notifier doubles; port validation failures are rejected promises; dependency-graph contract rejects core-to-SDK/adapter imports and child-process usage outside the platform runner |

Verification:

```text
pnpm exec vitest run packages/core/test/domain/properties.test.ts
Test Files  1 passed (1)
Tests       2 passed (2)

pnpm exec vitest run packages/core/test/state
Test Files  8 passed (8)
Tests       82 passed (82)

pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (34 files, 418 tests)
pnpm build          exit 0
```

## Limitations and carried blockers

- M0 is not complete: T003 is blocked on `FACTORY_API_KEY` and T004 is blocked on the Task tool
  policy plus non-Windows hosts. See `docs/evidence/M0/STATUS.md`.
- Only Windows 11 was executed. Linux and macOS remain in the T059 matrix.
- Property coverage is focused on canonical state encoding and dependency acyclicity; it is not a
  proof of every protocol or filesystem interleaving.
- No live Droid SDK compatibility is claimed from fakes. T015 owns the SDK adapter and live smoke.
