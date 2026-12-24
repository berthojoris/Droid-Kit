# T033 — Integration leader

Status: **VERIFIED for the core integration contract.** The live worker lane remains BLOCKED by T032 on the T003/T015 SDK credential and the T004 native Task policy gate. This evidence does not claim a live SDK session, a live Droid Task, or live end-to-end worker execution.

## Scope

- `packages/core/src/ports/git.ts`: `cherryPick` and owned-checkout `reset` requests; fixed expected head.
- `packages/core/src/ports/integration.ts`: idempotent integration-workspace contract and schemas.
- `packages/core/src/platform/git.ts`: real Git cherry-pick with conflict abort; reset with untracked cleanup; both refuse the main working tree.
- `packages/core/src/platform/integration-workspace.ts`: contained, canonicalised checkout under the repository's `.omd` tree; refuses symlinks, junctions, foreign repositories, non-canonical paths, dirty checkouts and checkouts this adapter did not create.
- `packages/core/src/integration/`: strict request schema, typed errors and the serialized `IntegrationLeader`.
- `packages/core/src/testing/fake-git.ts` and `fake-integration-workspace.ts`: deterministic Git and workspace fakes.
- Tests: `packages/core/test/integration/leader.test.ts`, `packages/core/test/ports/ports.test.ts`, `packages/core/test/worktrees/node-git.test.ts`.

## Contract

1. `integrate` requires a `reported` task whose live lease owner and fencing token match the request. A missing task, non-reported status, stale token or expired lease blocks before Git is touched.
2. The T030 worktree must belong to the same run and task and be `ready`. `verifyScope(id, resultCommit)` must have `HEAD == resultCommit` and every changed path inside the task's write scope. A committed result is not a clean checkout, so the leader separately requires `GitPort.status` on the worker path to report no uncommitted files. The leader never treats `WorktreeScope.clean` as "no changes".
3. Evidence ids are read with the requested source revision. Missing, stale, non-`pass`, foreign-run/task/base/plan records are rejected. A present `resultCommit` must match the integrated commit; the field is optional because the result is independently bound by `verifyScope`.
4. Calls are queued. One checkout per run lives at `.omd/integration/run-<runId>`; the workspace is created from the worktree base and reused idempotently only by the adapter that created it. A cold adapter, a second process or a dirty/foreign existing path fails closed instead of adopting it.
5. The commit is cherry-picked with a fixed expected head; the adapter refuses the main checkout. A conflict is aborted by the adapter and leaves the task `reported`; the aggregate gate does not run.
6. The aggregate validator runs in the integration checkout with the run/task/plan/base/result-commit context. Its returned evidence is schema-validated and must pass for this run, task, base, plan revision and integration commit. The leader renews the lease at one third of its TTL while the gate runs and aborts the gate if renewal fails. A fail, unknown, invalid or unbound result rolls the checkout back to the previous head.
7. A scheduler completion failure also rolls back before returning. A failed rollback marks the leader `integration-broken`; later calls fail closed and never complete the task. After a successful completion the checkout is reset to the integration commit and cleaned before the next task; failure to clean blocks the leader.
8. Completion occurs only after a passing aggregate result. The task merges the reported evidence ids and, when the evidence reader exposes `recordEvidence`, the immutable aggregate evidence id.
9. A read-only native result has no commit and is outside this integration path.

## Deterministic flow

`flow.mjs` builds the scheduler, fake Git, worktree, evidence reader, validator and leader from `packages/core/dist`:

```
workerStatusBefore=reported
integrationHeadChanged=true
integrationPath=C:/omd-t033-repo/.omd/integration/run-7c9e6679-7425-40de-944b-e07fc1f90ae7
aggregateStatus=pass
aggregateWorktree=C:/omd-t033-repo/.omd/integration/run-7c9e6679-7425-40de-944b-e07fc1f90ae7
validatorCalls=1
aggregateResultCommitBound=true
taskAfter=completed
dirtyWorker=scope-violation
dirtyWorkerValidatorCalls=0
dirtyWorkerTaskStatus=reported
conflict=integration-conflict
conflictTaskStatus=reported
conflictValidatorCalls=0
validatorFailure=validator-failed
validatorFailureTaskStatus=reported
validatorFailureHeadReset=true
rollbackFailure=rollback-failed
afterRollbackFailure=integration-broken
rollbackTaskStatus=reported
```

Command: `node docs/evidence/T033/flow.mjs`. Reproduced twice with identical output, 701 bytes LF, SHA-256 `e16ae560b54976381d60a3a10b0a0a49d286d1abf0595d8dac4003ae512b3b0e`.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Reported task and live lease required | `blocks on a lease that is no longer held by the caller`; flow `workerStatusBefore=reported` |
| Scope and base verified before Git | `rejects a scoped worktree that fails verification`; `verifyScope` result and `scope.base` checks |
| Committed result is not mistaken for a dirty checkout | `integrates a reported worker commit and completes the task`; fake scope reports `clean:false` for a committed result |
| Uncommitted worker changes block | `rejects uncommitted files in the worker checkout before touching Git`; flow `dirtyWorker=scope-violation` with zero validator calls |
| Evidence freshness and binding | `rejects stale or unsatisfied evidence before touching Git` (missing, stale, wrong commit) |
| Serialized integration | `serializes concurrent integration attempts and completes only once` |
| Conflicting changes block, no false success | `blocks a conflict without completing the task or running the aggregate gate`; flow conflict lines |
| Aggregate gate runs on the integrated checkout | `integrates a reported worker commit and completes the task`; flow `aggregateWorktree` and `aggregateResultCommitBound=true` |
| Failed gate rolls back | `rolls back a failing aggregate validator and keeps the task reported`; flow `validatorFailureHeadReset=true` |
| Lease loss during the gate is not completion | `rolls back if the lease expires during the aggregate gate` |
| Failed rollback fails closed | `blocks the leader after a failed rollback and never retries the patch`; flow `integration-broken` |
| Aggregate evidence recorded | `aggregates ...`; fake reader records `ev-0001` with the integration-validator identity, completed task contains it |
| Abort and close | `rejects an already closed leader and an aborted request` |
| Main checkout cannot be reset or cherry-picked | opt-in `cherry-picks a worker commit and aborts a conflicting pick` asserts `invalid-input` for both |
| Real Git cherry-pick/reset/conflict | opt-in test `cherry-picks a worker commit and aborts a conflicting pick` |
| Real Git workspace create/reuse/remove, cold refusal and dirty refusal | opt-in test `creates an idempotent integration workspace and removes it` |

## Gates

- `pnpm exec tsc -b --pretty false`: exit 0.
- Targeted `vitest run packages/core/test/integration/leader.test.ts packages/core/test/ports/ports.test.ts`: 21 passed.
- Opt-in real Git: 2 passed. The workspace test took 34.5s; the cherry-pick/reset/conflict test took 93.8s. Process startup is slow on this Windows host, so these remain opt-in with a 600-second per-test budget.
- `pnpm test -- --maxWorkers=4`: 60 files passed, 1 skipped; 680 tests passed, 7 skipped. The default 12-worker run hit five unrelated Windows `EBUSY` temp-directory cleanup errors in process/adapter tests; the same files passed serially (30 tests) and in the four-worker full run.
- `pnpm build`: exit 0, 28 generated plugin files, no drift.
- `pnpm run check:plugin`, `pnpm run verify:plugin`, `pnpm run format:check`, `pnpm run lint`: exit 0.

## Independent review

Three independent reviewers covered lifecycle/concurrency, Git safety and conventions/additions. Fixed after review:

- `WorktreeScope.clean` means "no changes", not "no uncommitted files". Removing `!scope.clean` fixes a P1 rejection of every real committed result; the leader now checks the worker path with `GitPort.status` for uncommitted files and the fake reports `clean:false` for a committed result.
- `cherryPick` and `reset` now refuse the main working tree by comparing the worktree git dir with the common dir; a real Git test covers both refusals.
- A failed cherry-pick abort falls back to `reset --hard` plus `clean -fd`, and a failure of both is `io` rather than silent residue.
- The workspace adapter tracks the checkouts it created. It rejects cold adoption, a changed run/base, a foreign repository and a dirty existing checkout; the leader rechecks cleanliness and head immediately before each pick and fails closed on residue.
- The aggregate evidence is parsed with `evidenceSchema` and bound to the run, task, base, plan revision and integration commit. A malformed or unbound result rolls back.
- The leader renews the lease at one third of the TTL during a long aggregate gate and aborts on renewal failure; it rechecks cancellation before picking, before recording evidence and before completion.
- The workspace handle is retained until `close` succeeds, completed checkouts are cleaned before the next task, and a failed cleanup blocks the leader.
- Shared `EvidenceRecordReader` and the shared `ClockPort`/`systemClock` replace duplicate declarations; the unexercised `newBranch` option and unused `isIntegrationError` guard were removed.

Retained after review: the aggregate evidence reader remains a narrow integration-facing contract; the local `errorCode`/`samePath`/freshness helpers stay local defenses; the `resultCommit` evidence field stays optional; real Git stays opt-in.

## Boundaries and limitations

- T032 is still BLOCKED on live SDK credentials and native Task policy. The integration tests use a reported fake worker, and the real Git tests exercise the adapter only.
- A crash after cherry-pick and before `Scheduler.complete` can leave the owned checkout ahead of the scheduler. A cold adapter rejects that orphan rather than adopting it; T036 must reconcile and clean it before retrying.
- Two processes have no shared serializer. The in-memory queue protects one leader instance, and the adapter's ownership map makes a second process fail closed on an existing checkout instead of sharing it.
- The lease heartbeat covers the aggregate gate. If the cherry-pick itself outlives the lease, renewal fails, the patch is rolled back and the task is not completed.
- The aggregate validator is injected; the command-validator adapter and hostile fixture matrix are T037.
- Only Windows 11 was executed; Linux/macOS Git/worktree behavior remains T059.
