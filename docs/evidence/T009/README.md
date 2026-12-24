# T009 — Run lock, task leases and heartbeat

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).
Owner: leader; initial implementation delegated to a worker subagent, then reviewed and hardened
in the main tree.

## Implemented

- `acquireRunLock` creates `run.lock` with `wx` and fsync, records the run id, owner UUID, host,
  PID, optional process start instant, acquisition/heartbeat/expiry instants and a positive
  fencing token. A second live claim fails with `LockHeldError`.
- A lock is only taken over after it expires **and** the recorded owner is provably gone. Foreign
  hosts, unknown liveness, probe errors and a live PID whose start instant matches are held.
  A different start instant is treated as PID reuse and permits takeover.
- Renewal validates the on-disk owner id, token and acquisition instant before writing a new
  heartbeat through a temp file, fsync and atomic rename. Replacements are never overwritten.
- A short-lived exclusive `run.lock.guard` serialises takeover, renewal and release. This closes
  the read-classify-replace race where two contenders could otherwise archive a fresh claim and
  both mint the same token. The guard is itself recoverable when expired and provably orphaned.
- Corrupt or unsupported lock/guard records fail closed and are left byte-identical for manual
  recovery. Release checks ownership before unlinking and treats a repeated release as absent.
- Task lease helpers reject missing, expired, foreign-owner and stale-token leases, and mint the
  next token above both the previous token and the attempt count.

## Concurrency findings from review

The initial worker implementation renamed the stale lock aside without rechecking its identity.
Two contenders could both classify the old record, the second could rename the first winner's
fresh claim, and both could then issue the same token. The main-tree review replaced that flow
with the guard plus an atomic replacement of the stale record.

Real Windows testing also exposed a transient `EPERM` when replacing a lock while another
process was reading it. Replacement now retries a bounded number of times with backoff while the
guard keeps writers out; the real-filesystem concurrency test is the regression test.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| Concurrent writer race | Fake ten-way acquisition and real-filesystem six-way stale takeover each produce exactly one winner; real test passed 20 consecutive runs |
| Stale claim | Expired dead-owner claim stolen with token 2; live and unverified claims refused |
| PID reuse | A live PID with a different start instant permits takeover; matching start refuses |
| Heartbeat | Renewal extends the expiry and preserves ownership; expired, missing, replaced and released claims are rejected |
| Safe orphan recovery | Expired guard with a dead owner is recovered; unreadable guard is left in place and fails closed |
| Windows sharing violation | `NodeLockFs` test replaces a live lock while readers are active and retries transient `EPERM` |

Targeted verification:

```text
pnpm exec vitest run packages/core/test/state
Test Files  8 passed (8)
Tests       82 passed (82)
```

Repository gates:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (31 files, 405 tests)
pnpm build          exit 0
```

## Limitations

- A clean release removes the lock file, so a later acquisition starts a new token chain at 1.
  Tokens are monotonic within one stale-takeover chain; callers must not treat them as globally
  monotonic after a release.
- Node cannot read a process start instant portably, so `nodeProcessProbe` records `null` by
  default. A live PID with a null recorded/observed start is refused rather than stolen. A custom
  platform probe can supply start instants without changing the lock.
- The guard is a lease with a 10 second TTL. A process paused longer than that inside a guarded
  critical section could overlap a new guard holder; this is the same bounded-lease assumption as
  the run lock and is documented rather than hidden.
- Only Windows was executed. POSIX and macOS execution remain covered by the T059 matrix.
