# T031 — Scheduler

Status: VERIFIED for the deterministic core scheduler. Worker launch, durable storage and goal-loop integration remain T032/T034/T036.

## Scope

This task adds `packages/core/src/scheduler/`:

- `types.ts` defines strict options (`maxConcurrency`, lease TTL, optional global attempt cap, bounded exponential backoff), the failure/retry/fencing snapshot schema and the typed claim/fail/stats results. External values are validated at the constructor and restore boundary.
- `engine.ts` implements one run's task state machine. Construction rejects a mixed run, duplicate ids, unknown dependencies, dependency cycles, a `ready` or active task with incomplete dependencies, an active task without a lease and a non-active task with one.
- Claim order is descending priority then ascending task id. A candidate is skipped when its declared write paths overlap an active task (segment-aware, case-folded on win32) or when the concurrency cap is full.
- Leases use the shared `nextTaskLease`/`assertLeaseValid` primitives. Start consumes exactly one attempt; heartbeat and start mint a token above both the task entry and a run-level high-water. The highest minted token per task survives lease release, expiry and snapshot restore, so a dead worker's token cannot be reused. Minting is globally monotonic within the run, so two tasks cannot receive the same token.
- `fail` classifies the failure through `classifyFailure`: retryable classes return the task to `pending` with `baseMs * 2^(attempt-1)` capped by `maxMs`; cancellation, permission, organization policy, unknown and irreversible outcomes are terminal. Terminal work cascades every transitively dependent task to `blocked`.
- The global attempt budget blocks every remaining pending/ready task once spent, so a caller cannot spin on a permanently unclaimable ready queue.
- `exportState`/`restore` round-trip tasks, retry times, latest failure records, the fencing high-water, every per-task fencing entry and the last logical instant. Restore rejects a foreign run, unknown/duplicate references, a missing or lowered fencing entry, an entry above the high-water, a high-water below a task token, a retry on a non-pending task and a failure newer than the snapshot. Logical time clamps to persisted task updates, so a resumed host clock that is behind persisted work does not poison every later call.
- The scheduler reads no filesystem, child process, model, engine or Droid session state. It uses an injectable clock and platform; production defaults to the host values. Durable storage, process coordination and worker execution are deliberately out of scope.

The shared failure vocabulary moved to `FAILURE_CLASSES` in `policy/policy.ts`; it remains one canonical list rather than a second scheduler enum.

## Evidence

The deterministic fixture is `docs/evidence/T031/flow.txt`, generated from the built `packages/core/dist/index.js` with a manual clock at `2024-05-01T10:00:00.000Z`:

```text
order=t-extra,t-a-high,t-b-high
remainingReady=t-low
capFourthClaim=null
claimFencingTokens=2,3,4
startStatus=running
startAttempts=1
pathConflictSkipped=t-b
pathConflictIndependent=t-c
win32CaseFoldBlocked=true
linuxKeepsCaseDistinct=true
retryDelayMs=1000
retryDelayClampedMs=1500
terminalAttempts=3
terminalStatus=failed
blockedCascade=t-child,t-grandchild
attemptBudget=budget-exhausted,t-b:blocked
budgetClaimAfter=null
budgetReadyBlocked=blocked
expiredLease=t-a
fencingTokens=3:4
staleLease=lease-invalid:fencing-token
restoredRunning=running
heartbeatFencingToken=4>3
futureUpdateClamped=true
clockRollbackClamped=true
tamper=state-invalid:fencing state is inconsistent with the task or high-water
nonRetryable=permission:failed,cancelled:cancelled,unknown:failed,engine/irreversible:failed
randomDagSeeds=1:12,2:12,3:12,4:12,5:12,6:12,7:12,8:12
```

The fixture asserts dependency order, the cap, write-scope conflicts, win32 folding, backoff growth and clamp, terminal retry classification, the blocked cascade, the global budget including leftover ready work, lease expiry and stale-token rejection, snapshot restore, a backward clock, a future task update, a fencing high-water mismatch and eight deterministic random DAGs. It was generated twice with the same SHA-256.

| Artifact | SHA-256 |
| --- | --- |
| `flow.txt` | `98d538b4d2483c89ddfb7e4ee8c3aff065e7b90e1ee0bff1f82ea720ebe3bbff` |

## Acceptance mapping

| TASK T031 acceptance | Evidence |
| --- | --- |
| Topological ready queue | Flow `order`/`remainingReady`; unit cases reject unknown/cyclic dependencies, never claim a dependent early, and demote a stale `ready` state |
| Priorities | Flow `order=t-extra,t-a-high,t-b-high` shows priority first and id tie-break; unit priority/id ordering case |
| Leases | Flow `fencingTokens=3:4`, `staleLease=lease-invalid:fencing-token`, restored-lease token rejection and a restored per-task rollback that cannot reissue a token below the high-water; unit fencing growth, heartbeat renewal, expiry and dropped-history cases |
| Retries/backoff | Flow `retryDelayMs=1000`, `retryDelayClampedMs=1500`, `terminalAttempts=3`, `nonRetryable`; unit backoff and classification cases |
| Budgets | Flow `attemptBudget=budget-exhausted,t-b:blocked`, `budgetClaimAfter=null` and `budgetReadyBlocked=blocked`; unit per-task and global budget cases |
| Dependency failure | Flow `blockedCascade=t-child,t-grandchild`; unit terminal, irreversible and non-retryable cascade cases |
| Concurrency cap | Flow `capFourthClaim=null`; random DAG checks every claim against the cap |
| Random DAG property | Flow `randomDagSeeds=1:12,...,8:12`; Vitest property case holds multiple concurrent leases and checks dependency, cap and write-conflict invariants |
| Restart/restore | Flow `restoredRunning=running`, `heartbeatFencingToken=4>3`, `clockRollbackClamped=true`, `tamper=state-invalid`; unit retry/active snapshot round-trips, high-water rollback, missing-history and tamper cases |

Targeted verification:

```text
$ pnpm exec vitest run packages/core/test/scheduler/scheduler.test.ts
Test Files  1 passed (1)
Tests       26 passed (26)
```

The default suite:

```text
$ pnpm test
Test Files  58 passed | 1 skipped (59)
Tests       649 passed | 5 skipped (654)
```

Repository gates: `format:check`, `lint`, `typecheck`, `build` (28 generated plugin files), `check:plugin` and `verify:plugin` all exit 0.

## Boundaries and follow-ups

- Core API only. No worker process, Droid session, SDK lane, worktree creation or goal-loop wiring is exercised here; those are T032/T033/T034.
- No durable storage or cross-process lock. `exportState` is a pure snapshot and the caller must reconcile before persisting; atomic state T034/T036 owns persistence and crash recovery. Two scheduler instances over the same state are not coordinated.
- Options are not part of the snapshot. A restore uses the caller's current concurrency, lease TTL, backoff and global budget; the engine config remains authoritative and must be validated by the integrating caller.
- Snapshot integrity is structural, not authenticated. The run-level high-water prevents a lowered per-task entry or a dropped fencing array from reissuing a token, but a consistent rollback of attempts, entries and high-water is indistinguishable from an older valid snapshot; the hash-chained journal and cross-process lock are T034/T036. Two scheduler instances restored from the same snapshot can mint the same next token.
- The global attempt budget defaults to the sum of every task cap, which permits normal per-task retries. A caller that needs a stricter run-wide cap must set `maxTotalAttempts` explicitly.
- `failures` keeps the latest failure record per task, not an append-only attempt history. The run journal (T034) is the audit surface for every attempt.
- A task with no declared write paths never conflicts. Read-only tasks can run concurrently; writer scopes must be declared by the caller (T032/T033).
- `reported`/`validating` are accepted as active snapshot states with live leases, but this task exposes no transition into them. Worker report/validation semantics belong to T032; `complete` accepts `running`.
- The scheduler does not enforce run/task deadlines or turn budgets from `policy`; the worker and goal loop supply those boundaries (T032/T034).
- Write-path folding uses `win32` only. macOS case-insensitive volumes are not folded; the path vocabulary and adapter behavior remain the canonical source.
- Only Windows was executed. Linux and macOS are CI/platform work (T059); the logic is platform-injected and has a win32-versus-linux test, but it has not run on those hosts.
