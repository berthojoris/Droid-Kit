# T036 — Cancel and crash recovery

Status: **VERIFIED for the core cancel and restart-classification contract.** This evidence covers the durable stop intent, owned-worker interruption, scheduler terminalization and one recovery pass over a claimed run. It does not claim a production CLI stop command, hook relaunch binding, live worker process, goal/ledger repair or integration-checkout cleanup. T032 remains blocked on the live worker lane.

## Scope

- `packages/core/src/recovery/errors.ts`: typed, content-free recovery failures.
- `packages/core/src/recovery/types.ts`: strict cancel record, recovery reports, injected scheduler/worker ports and the supervisor options.
- `packages/core/src/recovery/control.ts`: the durable, exclusive cancel record.
- `packages/core/src/recovery/supervisor.ts`: lock ownership, cancel ordering, restart classification and race recheck.
- `packages/core/src/recovery/index.ts`: barrel export.
- `packages/core/src/scheduler/engine.ts`: `Scheduler.cancelAll` used for run-level stop.
- `packages/core/src/index.ts`: barrel export.
- Tests: `packages/core/test/recovery/recovery.test.ts`.
- Architecture: the Cancel and crash recovery section in `docs/ARCHITECTURE.md`.

## Contract

1. **The stop intent is durable and first-writer-wins.** `RunSupervisor.cancel` creates `<runRoot>/cancel.intent` before it calls `WorkerRuntime.close` or `Scheduler.cancelAll`. The empty marker is created with `LockFs.createExclusive`, so publication is atomic and a crash after the exclusive open still leaves a valid terminal intent. `<runRoot>/cancel.json` is best-effort metadata with run id, UTC request time, bounded requester and reason; a missing or corrupt metadata file still means cancelled, while metadata without the marker fails closed. A second stop returns the existing intent instead of writing a new one.
2. **Stop is terminal even if cleanup fails.** A worker-stop failure or scheduler failure does not roll the intent back. The report is `cancelled` with explicit blockers; no completion receipt is needed. `Scheduler.cancelAll` moves every unfinished task to `cancelled`, preserves completed/superseded history and leaves failed/blocked verdicts intact. The stop record remains the authority for later launches and recovery.
3. **Only owned workers are interrupted.** The supervisor passes the run's `WorkerRuntime` to `close` and never enumerates host processes or kills by name. The existing runtime records the handles it launched, stops only those handles, and refuses foreign workers. The real-runtime test dispatches one worker, stops the run and observes both the worker and its scheduler task terminal.
4. **A stop recorded before a crash wins.** `recover` reads the cancel record before checking the run lock. A process that recorded intent and died still reports `cancelled` on the next launch and does not reconcile or relaunch work.
5. **Recovery requires a live claim.** Without a cancel record, `recover` requires its own `run.lock`, rejects a missing or expired claim, and renews an unexpired claim before touching scheduler state. An expired owner is `blocked`; its lease is not reconciled and no worker is reaped. A second process is rejected by the existing lock while the first claim is live.
6. **Crash and ambiguity are distinguished.** `recover` reconciles expired leases and reaps workers whose task is no longer leased to them. It reports `resumable` only when no scheduler task is active and no failed/blocked/cancelled task needs attention; `busy` when owned workers are still active; `blocked` when an active task has no worker owned by this runtime, when task failures need review, or when a cancelled task has no recorded stop intent. `completed` means the scheduler has no unfinished task, not that the goal completed.
7. **Cancellation is rechecked around recovery.** Because a stop may arrive while recovery is running, the supervisor reads the cancel record again after reaping and before reporting `resumable`; a stop observed there is settled as `cancelled`. A stop that lands after that read but before a caller dispatches new work is a residual caller-side check-to-dispatch window, documented below and assigned to T046 wiring.
8. **No permission or external side effect.** The layer reads and writes local run state only. It does not call a host goal API, create a worktree, edit source, publish, push, grant permissions or kill a process by name. The cancel reason and requester are bounded and stored without control characters; errors and public reports carry no prompts, transcripts, tokens or raw transport errors.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| User stop records intent immediately | `records stop intent before closing owned workers and cancels every unfinished task`; the fake worker's `close` callback reads the cancel record before returning. `interrupts only its own active worker when a user stops the run` repeats the order with a real `WorkerRuntime` and `FakeEngine`. |
| Stop is durable and idempotent | `records the first stop durably, sanitizes the reason and never rewrites intent`; `keeps the first intent when two stops race`; both observe one persisted record and no temporary files. |
| Corrupt or foreign intent is not overwritten | `rejects an invalid requester and fails closed on corrupted or foreign records`; orphan metadata without a marker raises `state-invalid`, while marker-only or corrupt metadata returns a terminal fallback and is never replaced. |
| Owned workers are interrupted and tasks become terminal | The real-runtime stop test asserts the worker record becomes `stopped`, `runtime.wait` returns `stopped`, the scheduler task is `cancelled`, and the report lists the stopped worker. The fake close test proves scheduler cancellation still runs when worker close fails. |
| Double launch is prevented | `prevents a second launch while the first claim is live, then allows it after release`; the second `acquire` raises the existing `LockHeldError`, and a fresh claim succeeds after release. |
| A cached expired claim is never reported as acquired | `blocks an expired owner without reconciling, then recovers under a new fencing claim`; a retried `acquire` raises `not-owner`, while `recover` returns `blocked` with zero reconcile/reap calls. A dead-owner probe then allows a higher-fencing claim. |
| Scheduler cancellation is directly covered | `cancels every unfinished task without rewriting terminal history`; it asserts the changed ids, terminal statuses, cleared leases and an `exportState`/`restore` round trip over pending, leased, running, completed, failed and blocked tasks. |
| Recovery failure classification is actionable | `classifies a scheduler invariant failure as state-invalid`; `RecoveryError('io')` is reserved for filesystem failures. |
| Crash is reconciled | `reconciles a crash, reaps its stale worker and reports resumable work`; `reaps a worker after its lease expires and leaves the run resumable` uses the real scheduler/runtime and observes a stale worker with no active task. |
| Ambiguity is not resumed | `reports an active task with no owned worker as ambiguous instead of resuming it`; status is `blocked` with the active task id and no cancellation. |
| Busy owned work is not resumed | `reports owned workers that are still active as busy`; status is `busy` and the worker list is explicit. |
| Stop before crash survives without a lock | `honours a stop recorded before a crash even when no lock was reacquired`; status is `cancelled` and the scheduler is terminalized. |
| A racing stop is not lost | `turns a stop that races recovery into cancellation before reporting resumable`; the fake reaper writes the record during recovery and the result is `cancelled`. |
| Per-task cancellation is not mistaken for a run stop | `treats a per-task cancelled worker as finished scheduler work`; a cancelled task is terminal, so the scheduler report is quiescent rather than blocked. |
| Recovery does not mutate without a claim | `refuses to reconcile without a claim`; no scheduler reconcile or worker reap call is made. |
| Boundary inputs are rejected | `rejects a relative run root and an invalid run id at the boundary`. |

## Gates

Observed on Windows 11, Node v24.19.0, pnpm 11.24.0:

- Targeted `pnpm exec vitest run packages/core/test/recovery/recovery.test.ts --reporter=verbose`: 18 passed.
- Targeted recovery + scheduler: 47 passed.
- Full `pnpm test -- --maxWorkers=4`: exit 0; 63 test files passed, 1 skipped (`node-git`, 7 skipped cases); 739 tests passed, 7 skipped.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`: exit 0.
- `pnpm build`: exit 0; 28 generated plugin files.
- `pnpm check:plugin`: exit 0, bundle is current (28 files).
- `pnpm verify:plugin`: exit 0, manifest valid.

## Independent review

Three independent read-only reviews covered the cancel store, the supervisor/scheduler transition, and the additions/conventions audit. They found one P1, several P2/P3 issues and no unresolved P0/P1 issue after the fixes:

- **P1 — per-task cancellation was misclassified as a run-level ambiguity.** The supervisor blocked any `cancelled` task without a cancel marker, but `WorkerRuntime.stop` legitimately cancels one task when the leader stops it. The guard was removed; `cancelled` is now a finished task status, and `treats a per-task cancelled worker as finished scheduler work` proves the scheduler report is quiescent.
- **P2 — the marker publication window was not crash-safe.** The earlier `createExclusive(cancel.json, payload)` could leave a zero-byte authoritative record after a crash. The stop authority is now the empty `cancel.intent` marker, created exclusively and fsynced; `cancel.json` is best-effort metadata. Marker-only/corrupt metadata returns a bounded fallback, and metadata without a marker fails closed. The store test covers marker-only, corrupt and foreign metadata.
- **P2 — `acquire()` returned a cached expired claim.** It now renews the cached handle and raises `not-owner` when renewal fails; the expired-owner test asserts the rejected retry. `ensureOwnership` also maps `LockLostError('expired')` from `renew` instead of re-deriving expiry from the cached record.
- **P2 — `Scheduler.cancelAll` had no direct test.** The scheduler suite now exercises pending, leased, running, completed, failed and blocked tasks, asserts the returned ids/statuses/cleared leases, and round-trips `exportState`/`restore`.
- **P2 — status vocabularies were duplicated.** Active/finished task subsets now live in `domain/task.ts`; ended worker statuses are exported from `workers/types.ts`; the scheduler and recovery supervisor consume the canonical sets.
- **P2 — supervisor options/input shapes were restated.** `RunSupervisorOptions` extends the lock options (omitting only its private temp-id hook), and `RunSupervisor.cancel` uses `CancelRequestInput`. The option type is forwarded rather than hand-copied.
- **P3 — failure classification was too coarse.** Scheduler invariant and worker state failures now map to `state-invalid`; `io` remains for filesystem failures. The supervisor test covers the scheduler path.
- **P3 — public surface cleanup.** Removed the unused `RecoveryError.blockers` field and unreachable error codes, unused recovery status constants, and duplicate control-character predicate; the run-file constant now lives beside `RunCancelStore`; the lock summary is a `Pick` of the existing lock owner shape. The obsolete temp-file assertion was replaced with an assertion on the marker.

Retained: the metadata writer still uses its own temp-write/rename sequence over `LockFs` rather than a shared atomic-record helper; the authoritative marker is the crash-safe primitive, and metadata is explicitly best effort. The supervisor report remains the single blocker carrier.

## Boundaries and limitations

- **Core API only.** No CLI stop/resume command, hook binding writer or plugin dispatch is wired. T019/T046 own the hook/CLI integration that must mirror the cancelled state and call `RunSupervisor.cancel`; a hook that only reads its existing session binding does not consult this record automatically.
- **No goal or integration reconciliation.** The supervisor classifies scheduler work. It does not repair a goal ledger, reset an integration checkout, remove a worktree or verify evidence. T029/T033 own those artifacts; T046 must compose their recovery with this supervisor.
- **No cross-process cancellation serializer.** The run lock prevents a second supervisor from reconciling the same claim. A stop writer does not take the run lock, so a stop can race recovery; the supervisor rechecks before reporting resumable, but the final check-to-dispatch window remains caller-owned.
- **Worker stop is bounded by the runtime adapter.** `WorkerRuntime.close` waits for the engine/native interrupt; this layer adds no extra deadline. A transport that never settles can delay cancellation, and a close failure leaves a blocker for manual inspection.
- **Orphan metadata requires inspection.** The marker is the authority; a marker with corrupt metadata is still cancelled and returns a bounded fallback record. Corrupt `cancel.json` without the marker is an inconsistent orphan and fails closed for manual inspection, because there is no terminal marker to trust.
- **No force kill or process enumeration.** The layer never searches host processes or kills by name. Orphan processes outside the runtime's recorded handles require the manual playbook.
- **Only Windows 11 was executed.** Linux/macOS lock probing, signals and path behavior remain T059/platform CI. No live Droid SDK, native Task, model turn, worktree, source edit, publish or push was exercised.
- **No separate run-status record.** The immutable cancel record is the terminal authority; the report returns `cancelled`. A future CLI may project that state, but this layer does not write a second status source.
