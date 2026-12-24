# T034 — Ultragoal loop

Status: **VERIFIED for the core orchestration contract.** The team bridge and final gate runner are injected contracts; this evidence does not claim a live Team run, a live SDK session, a T031/T033-backed bridge implementation, or that cleanup/review commands have a production adapter yet. T032 remains blocked on the live worker lane.

## Scope

- `packages/core/src/ultragoal/errors.ts`: typed, content-free loop failures.
- `packages/core/src/ultragoal/types.ts`: strict bridge result and final-gate evidence schemas; `TeamBridge`, `GoalFinalGates`, loop options and result contracts.
- `packages/core/src/ultragoal/loop.ts`: serialized `UltragoalLoop` over the T029 goal ledger.
- `packages/core/src/testing/fake-team-bridge.ts`: deterministic `FakeTeamBridge` and `FakeGoalFinalGates`.
- `packages/core/src/index.ts` and `packages/core/src/testing/index.ts`: barrel exports.
- Tests: `packages/core/test/ultragoal/loop.test.ts`.
- Deterministic fixture: `docs/evidence/T034/flow.mjs` and `flow.txt`.

## Contract

1. The loop loads the T029 goal and validates the exact plan card before dispatching anything. A completed goal is returned without redispatch. A goal with no runnable work and unfinished tasks returns `blocked` (or `failed` when a non-superseded task is failed) with the remaining ids.
2. Ready tasks are ordered by descending priority then stable id, capped by `maxParallel` (default 1, maximum 8). A candidate whose write paths overlap an already selected task is skipped; matching is separator-normalized and segment-aware, using the injected `platform` (default `process.platform`; case-folded on win32 and darwin). Tasks with no write paths never conflict. This is an optimization for the injected bridge, not a replacement for the T031 lease/write-scope guard.
3. One loop instance serializes its own runs; a second call while active is `busy`. There is no cross-process lock; T036 owns recovery.
4. Every selected task is checkpointed `running` before execution. After the bridge returns, the loop reloads the current ledger revision, processes each running task, and checkpoints `completed`, `blocked` or `failed` with the current revision. A completed result must contain at least one unique evidence id; the T029 store re-reads and binds those records. A completion whose evidence is missing or rejected is converted to a `failed` task. On abort or an unexpected mid-batch error, the loop attempts to settle every still-running task in the batch as `blocked` (abort) or `failed` (error) before propagating the failure; a crash or concurrent writer can still prevent settlement (T036).
5. Bridge failures are recorded as failed without storing the provider error message. The bridge `summary` is diagnostic input and is deliberately not persisted; checkpoint summaries are fixed `task <id> <status>` text. Unknown statuses, duplicate evidence ids, empty completed evidence and malformed results fail the task.
6. `retryFailed` and `retryBlocked` are opt-in and only redispatch a terminal task while it has attempt budget and its dependencies are complete. A mixed batch reports `failed` if any story failed, otherwise `blocked`. Blocked/failed results return with `remainingTaskIds`; they do not run final gates. `maxTasksPerRun` counts dispatched tasks and is bounded, so one call cannot loop forever.
7. Aborting checks the caller signal before dispatch and again around each bridge result. A running task whose caller aborts is settled `blocked`, then the run throws `aborted`. The signal is forwarded to the bridge and final gate runner, and rechecked after final gates. The cancellation result vocabulary and deadline enforcement remain T036/T032; this loop throws rather than returning a `cancelled` result.
8. All non-superseded tasks must be completed before final gates. A configured `GoalFinalGates` runner must execute cleanup, post-clean verification, final targeted verification and independent code/architecture review, then return the persisted evidence ids and invariant records. The evidence shape is derived from the goal completion schema; `NodeGoalStore.complete` validates freshness, chronological order, independence, approvals and invariant evidence. Missing runners, invalid shapes, missing reviews and stale evidence close nothing and leave the goal active. The goal completion schema has no separate final integration-proof field; per-task integration evidence is the T033 boundary.
9. The final gate runner is trusted for command execution; T037/T038/T039 own the production command-validator, review and anti-slop adapters. `TeamBridge` is a seam exercised by `FakeTeamBridge`; no production bridge binds T031 scheduling or T033 integration yet. The loop therefore proves orchestration and ledger safety, not that a completed result was actually integrated.
10. The loop never calls a host goal API, edits source, creates a worktree or writes host permissions. The ledger remains lifecycle evidence.

## Deterministic flow

`flow.mjs` builds a project-local goal store and evidence registry from `packages/core/dist`, creates a three-task DAG, and runs the loop with a two-task parallel bridge and a strict final gate:

```
firstGoalStatus=completed
firstGoalTaskCount=3
firstGoalCompletedTasks=3
firstGoalMaxParallel=2
firstGoalFinalGateCalls=1
firstGoalReviewer=flow-reviewer
firstGoalArchitect=flow-architect
missingEvidenceStatus=failed
missingEvidenceTaskStatus=failed
missingEvidenceGoalStatus=active
missingEvidenceFinalGateCalls=0
```

Command: `node docs/evidence/T034/flow.mjs`. Reproduced twice with identical output, 315 bytes LF, SHA-256 `0c535774d26e2952eb7d453b490307164646d7e5cd4f4c57b4679500689e06cf`.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Multiple independent stories run in parallel | `runs independent stories in parallel up to maxParallel`; flow `firstGoalMaxParallel=2` |
| Overlapping write scopes are serialized | `serializes stories whose write scopes overlap` |
| Dependent stories resume from persisted state | `executes the dependency DAG in order...`; flow three completed tasks |
| Failed story resumes | `resumes a failed story from the persisted ledger`; attempts become 2 |
| Blocked story resumes only on explicit opt-in | `resumes a blocked story when the caller opts in` |
| Incomplete reviewer cannot close | `refuses completion when the architect approval is missing`; goal remains active |
| Missing final evidence cannot close | `refuses a final gate with an invalid evidence shape`; `refuses to close a goal without a final gate runner` |
| Task evidence not in the ledger cannot close | `refuses a completed story whose evidence is missing from the ledger`; task becomes failed, final gates not called |
| Malformed bridge results fail closed | `rejects malformed bridge results before they can complete a task` |
| Abort settles a single running story | `marks a running story blocked when the caller aborts` |
| Abort settles every story in a parallel batch | `settles every running story when a parallel batch is aborted`; both tasks become blocked |
| Mixed failed and blocked batch is honestly failed | `reports a mixed failed and blocked batch as failed` |
| One loop serializes concurrent runs | `serializes concurrent runs on one loop instance` |
| No bridge error text or returned summary in the ledger | `does not store a bridge error message in the ledger`; `does not persist a returned bridge summary`; both read `ledger.jsonl` |
| Bounded runs remain resumable | `bounds one run at maxTasksPerRun and resumes the remaining work`; second run completes |
| A completed goal is a no-op | `returns completed on a second run without redispatching tasks` |
| Invalid configuration and wrong plan cards fail before dispatch | `rejects an invalid parallel or task limit before loading the goal`; `rejects a plan card that is not bound to the goal before dispatch` |

## Gates

- `pnpm exec tsc -b packages/core`: exit 0.
- Targeted `vitest run packages/core/test/ultragoal/loop.test.ts packages/core/test/goal/goal.test.ts`: 41 passed (21 loop cases plus 20 goal regression cases).
- `pnpm build`: exit 0, 28 generated plugin files.
- Full `pnpm test -- --maxWorkers=4`: exit 0; 61 test files passed, 1 skipped (`node-git`, 7 skipped cases); 701 tests passed, 7 skipped.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm check:plugin` and `pnpm verify:plugin`: all exit 0; plugin bundle current (28 files) and manifest valid.
- `node docs/evidence/T034/flow.mjs` reproduced byte-identical `flow.txt` after the review fixes: 315 bytes, SHA-256 `0c535774d26e2952eb7d453b490307164646d7e5cd4f4c57b4679500689e06cf`.

## Independent review

Two independent reviewers covered concurrency/lifecycle correctness and repository conventions/additions. The concurrency review found one P1 and several P2/P3 issues; the conventions audit found the same abort/status problems plus integration and schema-source concerns.

Fixed after review:

- A parallel abort, a checkpoint failure, or an unexpected mid-batch error now settles every still-running task in the batch (`blocked` on abort, `failed` on error) before propagating the failure. A new `maxParallel: 2` abort test asserts both tasks are blocked.
- Bridge prose is no longer persisted. Checkpoints use fixed `task <id> <status>` summaries; the privacy tests read `ledger.jsonl` and cover both a thrown error and a returned secret-bearing summary.
- `GoalError('io')` now maps to the distinct `io` code, so a disk failure cannot be mistaken for rejected evidence and converted to a failed story. The evidence-rejection fallback remains limited to `gate-blocked`/`invalid-input`.
- A mixed failed + blocked batch now reports `failed`; the last outcome no longer decides the status.
- The platform used for write-scope case folding is injected (`platform`, default `process.platform`), so tests and hosts can choose win32/darwin behavior without reading the host in the comparison.
- The final-gate evidence schema is derived from `completeGoalInputSchema` with the identity fields omitted, instead of maintaining a second completion vocabulary.
- Invalid loop limits, unbound plan cards, malformed/duplicate bridge evidence and the resumed `maxTasksPerRun` path are covered by tests. The test helper no longer carries a dead architect option, and `FakeGoalFinalGates` moved to its own testing file.
- A completed goal is validated against the supplied plan card before the idempotent return.

Retained after review: the bridge is a contract, not a T031/T033 production binding; final-gate command execution is injected; there is no run/task deadline, budget, `cancelled` result vocabulary or cross-process lock (T032/T036); the goal completion schema has no separate final integration-proof field; the write-scope check is advisory to the bridge and T031/T030 remain the enforcement boundary.

## Boundaries and limitations

- The bridge is a contract plus fakes. No live Team, SDK turn, worktree or integration is exercised; T032 remains blocked and T033's leader is not wired into this loop yet. The loop cannot prove that a bridge actually integrated a result.
- The final gate runner is a contract. It must run the actual cleanup, verification and independent review; a malicious or dishonest caller can return fabricated evidence ids, but the T029 store still rejects missing, stale, unbound or unapproved records. Production command execution remains T037/T038/T039.
- One loop instance serializes its own runs. Two processes can dispatch the same pending goal revision; the T029 expected-revision check makes one lose and T036 must reconcile. There is no crash recovery, lease ownership or cross-process fence here.
- A crash after the `running` checkpoint and before the completion checkpoint can leave a running task; a concurrent writer can also prevent batch cleanup. T036 owns reconciliation. The loop does not auto-retry running work on the next call because it could duplicate a worker.
- There is no deadline or resource budget at this boundary; a bridge that never settles can hold the loop's active slot until the caller aborts. T032/T036 own worker timeouts and cancellation vocabulary.
- The loop's write-scope check is advisory for the bridge; the T031 scheduler and T030 worktree scope remain the enforcement boundary for actual writes. The loop and scheduler have separate conflict helpers; the loop uses the injected platform option and does not replace scheduler backoff/attempt budgets.
- Only Windows 11 was executed; macOS/Linux scheduling and case behavior remain CI/platform work.
