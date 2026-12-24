# T010 — Policy and budgets

Status: implementation complete; full-workspace gates run during M1 integration.

## Scope

`packages/core/src/policy/` provides a pure decision layer for every worker and turn launch:

- run and task deadlines derived from `Run.createdAt` / `Task.createdAt` plus the effective
  timeouts;
- per-run budget overrides (`maxWorkers`, `maxAttempts`, `taskTimeoutMs`, `runTimeoutMs`) with
  settings defaults underneath;
- the active-worker cap, turn budget and attempt cap;
- the agent tool allowlist, plus a hard deny for write/execute tools on read-only roles;
- cancellation precedence over every other check;
- failure classification that never retries permission or organization denials and never
  retries an unknown outcome without reconciliation.

Cost is modelled as unknown, not zero. No billing or token total is claimed because the native
engine does not guarantee usage on every result.

## Verified locally

```text
pnpm format:check          exit 0
pnpm lint                  exit 0
pnpm typecheck             exit 0
pnpm test                  exit 0 — 24 files / 316 tests
pnpm build                 exit 0

pnpm exec vitest run packages/core/test/policy
23 tests passed
```

The full workspace gates include the policy module after it was exported from `@omd/core`.

## Decisions

- Denials are typed (`PolicyDenialCode`) and carry `terminal`, so callers cannot accidentally
  retry a host or organization deny.
- Concurrency denial is not terminal: a slot can free later. Attempt and turn exhaustion are
  terminal.
- A read-only role that lists a write tool in its allowlist is still denied; configuration can
  narrow a role but cannot widen it.
- `createBudgetSnapshot` includes a task deadline only when a task is supplied, avoiding a
  fabricated deadline for run-scoped checks.
