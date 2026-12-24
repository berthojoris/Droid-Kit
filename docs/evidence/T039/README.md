# T039 — AI slop cleaner core

Status: **VERIFIED for the core cleanup contract.** Production planner, executor, workspace and validator adapters plus the `/omd-ai-slop-cleaner` CLI remain T046 work. This evidence does not claim a live model cleanup, a source edit by the core, or Linux/macOS execution.

## Scope

- `packages/core/src/ports/slop.ts`: planner, executor, workspace and validator contracts, canonical snapshot equality and plan/snapshot/result schemas.
- `packages/core/src/slop/`: strict request/result schemas, the bounded `SlopCleanup` engine, typed boundary errors and exports.
- `packages/core/src/ports/validator.ts` and `packages/core/src/platform/command-validator.ts`: optional expected-diff argument so a validator can bind evidence to the exact snapshot.
- `packages/core/src/ports/index.ts` and `packages/core/src/index.ts`: public exports.
- Tests: `packages/core/test/slop/slop.test.ts` and the diff-binding case in `packages/core/test/ultraqa/command-validator.test.ts`.

## Contract

1. A request binds the canonical run context, a unique path scope of 1–10,000 entries, 1–16 unique validator ids and an optional pass bound. The default and hard maximum are four passes. The parsed request is cloned at the engine boundary; the planner and executor receive their own copies of the context, scope, plan item and snapshot.
2. The workspace is snapshotted before planning. The snapshot base must equal `context.repoBase` and every baseline changed file must be inside the declared scope. Baseline validators run before the planner and must return schema-valid pass evidence bound to the run, plan revision, repo base, task/commit, argv, cwd, the exact baseline `diffSha`, exit 0 and either no test results or at least one passed test with zero failures. A missing, malformed, unbound or empty-test baseline is `blocked/baseline-failed`; a validator exception, duplicate evidence id or malformed record is `blocked/validator-error`.
3. An empty baseline diff or an empty plan is `no-change/plan-empty`. A plan is rejected as `blocked/plan-invalid` before execution if it is malformed, has duplicate ids, is longer than the pass bound, or names a path outside the scope. A baseline outside scope or on another repo base is rejected before planning.
4. One pass applies one plan item through the injected executor. The apply result must have a non-empty changed-file list entirely in scope, no evidence id that already exists in the cleanup, a post-apply snapshot different from the previous snapshot on base, digest, count and sorted file list, and fresh validator evidence bound to that exact snapshot `diffSha`.
5. A failed validator, failed test count, skipped-only test record, out-of-scope edit, malformed apply result, unchanged snapshot, snapshot failure or exception rolls back the pass. Snapshot equality is the canonical `sameSlopSnapshot` shared with the result schema. Rollback uses an isolated signal rather than the caller's aborted signal, is bounded at 30 seconds, verifies the restored snapshot against the baseline, and reruns the validators; it is reported as restored only when that proof passes.
6. A failed rollback records the observed snapshot when one can still be read and omits `final` when the state is unknown; the engine does not invent a baseline snapshot. A restored failed pass yields `rolled-back`; an unverified rollback yields `blocked`. Regression evidence and the failed pass record are retained in both cases. A pass that leaves the full snapshot unchanged is stalled and rolled back; a cleanup whose final snapshot equals the baseline is stalled rather than cleaned.
7. The whole cleanup is bounded by a deadline (default ten minutes, configurable from 100 milliseconds to one hour). A pre-aborted request throws `aborted` before the workspace is read. An abort during a pass rolls back the applied change and returns `aborted` when restoration is proved; an abort between passes restores the baseline, retains the verified pass and returns `blocked/aborted` because no failed pass exists for the `rolled-back` status.
8. The result schema enforces sequential pass numbers, a unique evidence-id union covering baseline, verification and rollback records, and status consistency: `cleaned` requires every pass verified, verification evidence, a recorded final snapshot and a changed snapshot; `no-change` requires no passes and an unchanged final snapshot; `rolled-back` requires an attempted, restored rollback, a baseline-equal final snapshot and at least one non-verified pass. `final` is optional only for a blocked result whose state could not be observed. Errors use `SlopError` with a stable code; messages do not echo adapter text, though the raw failure may remain in `cause` and must not be logged raw.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Baseline runs before planning | `runs a successful baseline before planning and blocks a failed baseline` asserts validator order and zero planner calls |
| Only bound, passing baseline evidence is trusted | `treats an unbound passing evidence record as a baseline failure`, `treats a failed test count in a passing validator as a regression`, `does not treat a suite that executed no tests as passing evidence` |
| Baseline base and scope are enforced | `rejects a baseline snapshot from a different repo base`, `rejects a baseline that is not covered by the declared scope` |
| Empty work is not claimed as cleaned | `treats an empty plan as no change without touching the workspace` asserts zero executor calls and `no-change` |
| Plan is scoped and bounded | `rejects a plan that names a path outside the declared scope`, `rejects a plan longer than the configured pass bound`, `rejects a malformed plan before execution` |
| Adapter input cannot rewrite engine state | `isolates planner input from the engine scope, context and baseline`; the planner mutates scope, run id and source, while the result keeps the declared run, baseline and scope check |
| A behavior-preserving pass is verified | `applies a planned pass and verifies it against the baseline` asserts the executor input, post-pass evidence, result schema validity and `cleaned` result |
| Evidence is bound to the validated snapshot | `requires post-apply evidence to bind the validated diff digest`; the post-apply validator omits the expected digest and the pass is rolled back. `records the expected diff digest when the caller supplies one` proves the command adapter records it |
| Regression is rolled back with evidence | `rolls back a regression and keeps both baseline and regression evidence`; baseline and regression evidence ids remain in the result |
| Unrelated edits are rejected | `rolls back a cleanup that edits a file outside the scope`; the out-of-scope pass is `out-of-scope` |
| First-pass exceptions still restore | `rolls back a cleanup exception even when it is the first pass` |
| A failed rollback is not fabricated as baseline | `blocks when rollback itself cannot be verified` now asserts `final` is the observed cleaned snapshot; `does not invent a final snapshot when rollback and rescue snapshot both fail` asserts `final` is absent and the result still validates |
| Net-zero cleanup is stalled and rolled back | `stops a net-zero cleanup instead of claiming a clean result`; `rolls back a pass whose full snapshot did not change even when the digest matches` |
| Base changes mid-cleanup are rejected | `rolls back a post-apply snapshot that moved to another repo base` |
| Validator crash is distinct from a test failure | `distinguishes a validator crash from a test failure`; baseline is `blocked/validator-error`, post-apply is `rolled-back/validator-error` |
| Duplicate evidence fails closed | `blocks duplicate evidence ids instead of throwing a raw schema error`, `rolls back when an apply evidence id collides with baseline evidence`, `rolls back when a post-apply validator reuses an existing evidence id` |
| In-flight and between-pass aborts restore | `stops an in-flight abort and restores the baseline`; `stops between passes, restores the baseline and records the verified pass` exercises `abortResult` |
| A hung adapter is bounded | `bounds a hung executor with a deadline` returns `deadline-exceeded` |
| Already-aborted request does no work | `rejects an already aborted request before reading the workspace`; zero snapshots |
| Malformed requests do no work | `rejects malformed requests before workspace access` |

## Gates

- Targeted `pnpm exec vitest run packages/core/test/slop`: 1 file, 30 tests passed, exit 0.
- Full `pnpm test -- --maxWorkers=4`: 67 files and 832 tests passed, 1 file with 7 opt-in cases skipped (`node-git`), exit 0.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm check:plugin` and `pnpm verify:plugin`: exit 0. The generated bundle is current at 28 files and the manifest verifier accepts it.

## Independent review

An independent read-only audit covered the engine, schemas, fakes and tests. It found four P1 issues and six P2 issues; all were fixed before this evidence was marked verified:

- **P1 shared mutable inputs.** The planner and executor received the engine's request, scope, baseline and snapshots by reference, so a planner could widen scope or rewrite the run id and a net-zero cleanup could be reported `cleaned`. The boundary now clones the parsed request, and every port receives a fresh copy of context, scope, item and snapshot.
- **P1 no deadline.** There was no run-level timer and rollback used an unbounded fresh signal. The cleanup now has a validated deadline, a linked abort controller and a bounded rollback/snapshot/validation path.
- **P1 fabricated final snapshot.** A failed rollback returned `final = baseline` without observing the workspace. `final` is now optional for an unobserved blocked result, and a rescue snapshot is attempted when possible.
- **P1 unbound verification evidence.** Post-apply evidence did not identify the validated tree. `ValidatorPort.evaluate` now accepts an expected diff digest, `CommandValidator` records it, and the engine requires it for baseline, pass and rollback evidence.
- **P2 duplicate evidence and schema throws.** Duplicate ids across checks, apply results and rollback are detected before result assembly and fail closed instead of throwing after edits remain.
- **P2 two snapshot comparators.** The engine and result schema now share one canonical comparator, including base and sorted file identity.
- **P2 stalled pass left edits behind.** A pass with an unchanged full snapshot is rolled back instead of returning a blocked result with the mutation in place.
- **P2 snapshot base was unbound.** Baseline and post-apply snapshots must match `repoBase` and the baseline base.
- **P2 validator crashes were called regressions.** The engine now emits `validator-error`.
- **P2 skipped-only suites passed.** A present test result now needs at least one passed test and zero failures.
- **Test gaps addressed.** The suite now covers mutation isolation, diff binding, base changes, validator crashes, skipped-only tests, duplicate evidence across categories, unknown final state, between-pass abort, per-pass stalls and a hung adapter deadline.
- **Retained:** a baseline whose changed files are outside the declared scope throws `invalid-input` after the snapshot while an equivalent plan problem returns `blocked/plan-invalid`; this is a caller-contract error and is documented rather than silently normalized. Rollback is intentionally not cancellable by the caller's signal but is bounded. Only a blocked result may omit `final`.

## Boundaries and limitations

- Core API only. `/omd-ai-slop-cleaner` remains `NOT BUILT` in the parity matrix until T046 binds the CLI, a real planner/executor, workspace snapshots and validator discovery.
- The core does not own the worktree or run `git`. The workspace adapter must make snapshot and rollback atomic enough for the run; an adapter that lies about restoration defeats the evidence.
- Validators are trusted to derive pass from the command they ran. The core checks binding, uniqueness, exit 0, at least one passed test and the exact diff digest, but cannot prove a test suite is meaningful.
- A cleanup can preserve tests while changing behavior they do not cover. The acceptance claim is bounded to the supplied validators.
- The run deadline bounds the core's wait, but an adapter that ignores its signal can continue in the background after the result is rejected. Rollback itself is bounded at 30 seconds.
- The engine does not prove a rollback adapter reverted only its own edits; it proves the observed snapshot matches the recorded baseline.
- No production plan/execute/rollback adapter, live model turn, source edit or Linux/macOS execution is exercised by this evidence.
