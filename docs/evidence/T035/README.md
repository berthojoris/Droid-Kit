# T035 — Autopilot orchestration

Status: **VERIFIED for the core phase-orchestration contract.** The interview, plan, execution and QA phase drivers are injected contracts. This evidence does not claim a production CLI, hook, live model turn, live worker, Plan Card publisher or QA validator. T032 remains blocked on the live worker lane, and T037 owns the real validator loop.

## Scope

- `packages/core/src/autopilot/errors.ts`: typed, content-free orchestration failures.
- `packages/core/src/autopilot/types.ts`: strict request/config/handoff/verdict schemas, phase input/output contracts, run status and result.
- `packages/core/src/autopilot/engine.ts`: the state machine, handoff validation, goal reload, bounded replans, abort and busy handling.
- `packages/core/src/index.ts`: barrel export.
- Tests: `packages/core/test/autopilot/autopilot.test.ts`.
- Architecture: the Autopilot paragraph in `docs/ARCHITECTURE.md`.

## Contract

1. **Mandatory order.** Every run starts with `interview`, then `plan`, then `execute`, then `qa`. A blocked or failed execution returns without running QA; it does not fabricate a QA verdict. A phase cannot be skipped by returning a different shape: malformed or missing handoffs fail as `prerequisite`.
2. **Parent ownership.** The request is validated and its project root normalized. The parent session id stays on the request. The interview handoff must be a completed session with a spec at the canonical `interviewArtifacts` path; the recorded SHA-256 and byte length must match the returned Markdown, and the session parent, project root, brief and profile must match the request. Repository facts use the same `interviewFactSchema` and 1–20 bound as the interview contract. The plan handoff must cite that interview id, parent and spec digest.
3. **Plan gate.** The plan must be review mode with `reviewRequired`, use the canonical plan path, bind the exact plan revision and bytes through its card, match the canonical `buildPlanSummary` of the artifact, carry an approved independent review and pass `authorizePlanExecution`. A plan without approval never reaches execution. The card is lifecycle evidence, not a host permission.
4. **Execution gate.** The execution phase returns a goal and task ids. The autopilot reloads the goal by id from the injected `GoalStore`; it does not trust the returned goal object. It requires the same run, `assertPlanBinding` including the goal scope, remaining ids exactly equal to the goal's non-completed/non-superseded ids, task ids that exist, and either a completed goal whose completion binds the approved card or an active goal with remaining work. Only completed execution reaches QA.
5. **QA gate.** The QA verdict must bind the same goal, plan revision, plan digest and card digest. Informational `passed`, `replan`, `failed` and `blocked` statuses are distinct. A passing verdict needs at least one unique evidence id; a replan needs evidence and an interview/plan scope; a non-replan verdict may not carry a scope. The autopilot validates the verdict and evidence ids structurally but does not read the evidence records; the phase driver and T037 own that proof.
6. **Bounded replan.** A replan increments the cycle and replan counters, clears the previous execution and QA results, and re-enters the interview or plan phase with the QA summary and evidence ids. The limit is two by default and validated to 0–5. Repeating the same plan bytes or the same interview spec stops as `blocked`; exhausting the budget stops as `blocked` before dispatching another phase. A successful revised plan can complete a second cycle, as tested.
7. **Cancellation and concurrency.** A signal is checked before the run and before and after every phase. An already-aborted signal calls no phase; an abort during a phase rethrows `aborted`; other failures become a `phase-failed` error with the raw cause retained only on the error object. One `Autopilot` instance accepts one active run; a second call is `busy`. A completed goal remains completed if QA later fails or requests a replan; the goal and QA records are reported separately and are never silently reopened.
8. **No side effects here.** The autopilot does not edit source, create a worktree, call a host goal API, publish, push, grant permissions or write phase history. Phase drivers own those effects. The T023/T024/T025/T028/T029/T034 stores own the persisted artifacts that the handoff validators bind.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| End-to-end spec -> independent review -> execution -> QA | `runs spec, independent review, execution and QA in order and completes`; real `createInterview`/spec store, real plan/Ralplan approval, real T029 goal completion through `UltragoalLoop`, and a bound QA verdict. The test asserts phase order, cycle/replan counts, interview digest, plan card, goal id/status, QA evidence and zero blockers. |
| Parent phase ownership and handoff binding | `rejects an interview handoff from another parent before plan`; `rejects an interview handoff with a different brief before plan`; `rejects a plan that does not bind the current spec`; `rejects a plan without an approved independent review`. |
| Repository facts cannot seed an invalid interview | `rejects a request without repository facts before the first phase`; the request uses the interview schema's 1–20 fact bound. |
| No skipped phase | The happy-path test asserts `interview, plan, execute, qa`; `returns blocked from an open execution goal without running QA` asserts the terminal path omits QA rather than inventing it. |
| Execution is reloaded from the ledger | `rejects an execution result whose goal is not persisted`; a returned but unpersisted goal fails before QA. |
| QA cannot be bound to another plan or claim a pass without evidence | `rejects a QA verdict bound to a different plan`; `rejects a passing QA verdict without evidence`. |
| Replan is bounded and cannot loop forever | `re-enters planning and stops when the replan repeats the same plan`; `re-enters the interview and stops when the replan repeats the same spec`; `stops a replan loop at the configured budget without dispatching again`; `revises the plan and completes a bounded second cycle after QA replans`. |
| One instance has one active run and releases it | `serializes one active run and rejects a concurrent call`; the test completes a second run after the first finishes. |
| An already-cancelled run calls no phase | `does not call any phase when the run is already aborted`. |
| An in-flight cancel returns `aborted` and releases the slot | `aborts an in-flight phase and releases the active slot`; a fresh run completes afterward. |
| A phase failure is content-free in the public error | `wraps a phase failure without putting its message in the public error`; the original failure is retained only as the error cause. |
| Invalid limits fail before phase work | `rejects an invalid replan budget before the first phase`. |

## Gates

Observed on Windows 11, Node v24.19.0, pnpm 11.24.0:

- `pnpm exec tsc -b packages/core`: exit 0.
- Targeted `pnpm exec vitest run packages/core/test/autopilot/autopilot.test.ts --reporter=verbose`: 19 passed.
- Full `pnpm test -- --maxWorkers=4`: exit 0; 62 test files passed, 1 skipped (`node-git`, 7 skipped cases); 720 tests passed, 7 skipped.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`: all exit 0.
- `pnpm build`: exit 0; 28 generated plugin files.
- `pnpm check:plugin`: exit 0, bundle is current (28 files).
- `pnpm verify:plugin`: exit 0, manifest valid.

## Independent review

One independent correctness/conventions review covered the autopilot source, its tests, the composed T023/T025/T029/T034 APIs, the architecture paragraph and this evidence file. It found no P0/P1 issue and confirmed the mandatory order, bounded replan, no-progress guards, goal reload, busy/abort behavior and real artifact fixtures. It also confirmed the plan no-progress check cannot false-positive because the rendered plan embeds the source spec digest.

Fixed after review:

- **P2:** the interview handoff now must match the request brief and profile, not only parent and project root. The new `rejects an interview handoff with a different brief before plan` test proves the plan phase is not called.
- **P3:** `repoFacts` now reuses `interviewFactSchema` and the interview contract's 1–20 bound instead of accepting zero or 21–64 facts that `createInterview` would reject. The new request-validation test covers an empty list.
- **P3:** the execution status now uses the canonical `ultragoalRunStatusSchema` / `ULTRAGOAL_RUN_STATUSES` instead of restating the enum in the autopilot handoff.
- **P3:** the plan summary now uses the exported `buildPlanSummary`, and execution binding now uses `assertPlanBinding`, including the goal scope. This removes two field-by-field copies from the autopilot.
- **P3:** tests now cover a rejected phase (`phase-failed`, message not exposed, cause retained), an in-flight abort (`aborted`) followed by a successful run, release of the busy slot, and repository-fact validation.

No finding was left unresolved. The review's read-only checks also observed 15 passing tests before the fixes; the post-fix suite is 19 passing tests.

## Boundaries and limitations

- **Phase drivers are contracts.** The tests use real persisted interview/plan/ralplan/goal artifacts where the contract can be exercised, but the phase adapters themselves are injected. There is no production composition that launches a model, runs a worktree, creates the team bridge or executes the QA validator. T032 is blocked; T033 is not wired into the execution phase; T037/T038/T039 own production command, QA and review adapters.
- **QA evidence is not verified.** A passing QA verdict needs a non-empty unique evidence id list, but the autopilot does not read those evidence records. A trusted driver can report a false pass; T037 must bind and verify the actual fixture/test evidence.
- **No durable autopilot state.** Phase history is returned for one call. A crash between phases cannot resume the run; the child artifacts may be durable, but T036 owns reconciliation and a resume protocol.
- **No phase deadline or resource budget.** A driver that never settles can hold the active slot until the caller aborts. T032/T036 own worker timeouts and cancellation vocabulary.
- **Completed goal is not reopened.** If QA fails or requests revision after a goal has completed, the goal remains completed. This preserves the immutable goal ledger; a QA problem is reported alongside it. A future supervisor must decide whether to create a new goal rather than mutate the completed one.
- **No cross-process lock or hook binding.** One instance serializes its own runs only. Two processes can orchestrate the same project; the goal store's revision checks are the only shared guard. Hook lifecycle ownership is T019/T046.
- **Structural, not filesystem, handoff proof.** The autopilot validates canonical path strings, digests and byte lengths, but it does not re-read the Markdown or reject a symlink itself; the artifact stores perform those checks when the driver saves. The driver and stores are trusted adapters.
- **Only Windows 11 was executed.** Linux/macOS path behavior, case folding and signals remain CI/platform work. No live Droid SDK, native Task, model turn, worktree, source edit, publish or push was exercised.
