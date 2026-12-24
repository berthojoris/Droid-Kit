# T046 — Operator CLI

Status: **VERIFIED for the bounded read/control operator surface.** Live team lifecycle and resume dispatch remain blocked by the T032 worker gate; goal mutations remain typed core API calls. This evidence does not claim a live worker launch, a model turn, or Linux/macOS execution.

## Scope

- `packages/cli/src/operator.ts`: id resolution, read-only run and goal status, resume classification, durable cancel and the blocked team/goal command surfaces.
- `packages/cli/src/index.ts`: command dispatch.
- `packages/cli/src/main.ts` and `packages/cli/package.json`: the `omd` executable entry point.
- `packages/core/src/goal/node-store.ts`: an opt-in `repairProjection: false` read-only load mode.
- `packages/cli/test/operator.test.ts`: 15 CLI cases against real temporary state.
- `docs/CLI_AND_CONFIG.md`, `docs/ARCHITECTURE.md`, `docs/PARITY_MATRIX.md` and `TASK.md`: operator contract.

## Contract

1. `omd status [run-id|goal-id] [--run <id>] [--goal <id>] [--project <absolute-path>] [--json]` resolves a full id or unique prefix across `.omd/runs` and `.omd/goals`. A prefix matching more than one target, or an implicit selection with more than one target, exits `7` and reports the candidate kinds/ids. A missing target exits `3`. Explicit selectors cannot be combined with a positional id.
2. Run status reads only the schema-valid `snapshot.json`, optional `run.lock` and optional `cancel.intent`/`cancel.json`. It rejects a foreign run id, a foreign task, a symlink/non-file state file, and a state path that resolves outside the project. It never opens the journal (opening can quarantine a corrupt tail) and never writes or repairs state. Output includes the snapshot revision, task counts, evidence/agent counts, lock state, cancellation record and fixed warnings.
3. Goal status verifies the ledger and immutable revisions through `NodeGoalStore.load`. The store is constructed with `repairProjection: false`, so a stale or missing root projection is rejected rather than rewritten. The read constructs the evidence reader but does not read evidence records.
4. `omd resume <run-id>` is classification only. A stop intent or `cancelled` status exits `4`; a completed run exits `3`; an active lock or cancelling run is `7`; an expired or invalid lock is `3`; a blocked/failed run requires `--authorize`. A resumable decision exits `0` but prints that a runtime must claim the lock, reconcile workers and dispatch work. It never hides a lock, stop intent or authorization requirement.
5. `omd cancel <run-id> [--reason <text>]` validates the run and reason, writes the durable `RunCancelStore` intent and metadata, and is idempotent. It reports `workersStopped: 0` because the CLI owns no workers; the owning runtime must settle active work. The run snapshot is not changed.
6. `omd team status|start|resume|shutdown` reports the T032 live-worker blocker and never starts or stops a worker. `omd goal status` is read-only; `goal create/steer/checkpoint/complete` is blocked in the CLI because typed mutation input and caller ownership are not wired.
7. Success JSON is written to stdout. Errors with `--json` are written to stderr as a bounded `{schemaVersion, error:{code,message,candidates?}}` document. Exit codes are `0` success/read, `1` state or IO failure, `2` invalid input, `3` blocked/not found/unsupported, `4` cancelled and `7` ambiguous/busy/conflict. Messages never echo raw state contents.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Status is nonmutating for a run | `prints run status as JSON and human text without mutating state` computes the state-tree digest before and after; only read APIs run. `rejects a non-file state path instead of reading through it` rejects a directory where the snapshot file is expected. `rejects a symlinked runs directory instead of following it` uses a directory junction and confirms the outside snapshot was not read or changed |
| Status is nonmutating for a goal | `reads a verified goal status and does not repair or rewrite its state` compares the tree digest around the verified ledger load |
| A stale goal projection is refused, not repaired | `refuses to repair a stale goal projection from a read-only status` steers to revision 2, restores the revision-1 root, and asserts `state-invalid`, unchanged bytes and an unchanged tree |
| A missing goal root is invalid state, not a missing goal | `treats a missing goal root projection as invalid state, not a missing goal` deletes `goal.json`, asserts exit `1`/`state-invalid` and an intact ledger |
| Malformed cancel metadata cannot make resume fail open | `blocks resume when orphan cancel metadata cannot be trusted` writes `cancel.json` without an intent, observes `cancelState: "invalid"` plus a warning, and gets a blocked resume with exit `3` |
| Ambiguous IDs are an error | `rejects ambiguous prefixes and an implicit selection with more than one target` covers a shared prefix, implicit multi-target selection and a missing id (exit `3`) |
| Explicit selectors resolve a mixed run/goal store | `uses explicit selectors when a run and a goal are both present` covers `--run`, `--goal`, wrong-kind selection and selector-plus-positional rejection |
| Resume does not mutate and requires authorization | `classifies resume eligibility without changing state` compares the tree digest and checks blocked/failed `--authorize` behavior |
| A stop intent wins and locks are visible | `reports busy locks and durable cancellation as terminal for resume`; `reports an expired lock and refuses to resume it without ownership recovery` |
| Cancel is durable, idempotent and does not rewrite the snapshot | `writes a durable cancellation marker idempotently and leaves the snapshot intact` checks both marker files, the metadata, byte-identical snapshot and the completed-run refusal |
| Team and untyped goal mutations are blocked | `keeps team mutations and untyped goal mutations blocked` covers team status/start, goal create and an unknown action |
| JSON/error/help conventions are stable | `uses JSON errors on stderr and a fixed exit for malformed arguments` covers malformed flags, help, malformed snapshot and exit `1` |
| The package exposes a real executable | `packages/cli/package.json` maps `omd` to `dist/main.js`; the build emits the shebang entry point and `node packages/cli/dist/main.js --version` prints `0.0.0` |

## Gates

- Targeted `pnpm exec vitest run packages/cli/test/operator.test.ts`: 1 file, 15 tests passed.
- Targeted `pnpm exec vitest run packages/cli`: 3 files, 19 tests passed.
- Full `pnpm test -- --maxWorkers=4`: 68 files passed, 1 skipped; 847 tests passed, 7 skipped, exit 0. The skipped `packages/core/test/worktrees/node-git.test.ts` suite is the existing opt-in Git integration suite.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`: exit 0 (Prettier, ESLint, `tsc -b`).
- `pnpm build`: exit 0, generated 28 plugin files.
- `pnpm check:plugin`: exit 0, plugin bundle current (28 files).
- `pnpm verify:plugin`: exit 0, manifest valid.

## Independent review

A read-only independent audit of `operator.ts`, its tests, the NodeGoalStore option and the operator docs was run before the final gates. No P1 issue was found. The two P2 issues were fixed:

1. Resume failed open when cancel metadata was unreadable. `readRunStatus` degraded a `RunCancelStore` failure to a warning while leaving `cancel: null`, and resume only looked at the cancel record. Status now exposes `cancelState: "none|present|invalid"`; invalid cancel state blocks resume with exit `3`, and status prints `cancel: invalid`. Regression: `blocks resume when orphan cancel metadata cannot be trusted`.
2. A goal with an intact ledger but a missing `goal.json` was reported as not found. `readGoalStatus` now returns state-invalid (`1`) when the root projection is absent. Regression: `treats a missing goal root projection as invalid state, not a missing goal`.

Actionable P3 fixes in the same pass: `safeDirectory` now returns the canonical real path, empty flag values are rejected, `--help` no longer bypasses malformed/missing-value parsing, `team` validates the project, a completed run is refused by `cancel`, and goal `io` errors keep exit `1`. The docs were aligned with the actual `cancelState` and root-projection behavior.

Remaining low-severity limitations are recorded below rather than silently fixed: the concurrent-cancel `mutated` flag can be optimistic when a second writer races, `--project` defaults to the current directory while help presents it as an absolute path, and the lstat/read sequence is not atomic against a concurrent local attacker. The audit also noted that the packaged `@omd/droid-adapter` CLI dependency is currently unused; it is retained because the CLI package will consume the adapter when the live runtime lands.

## Boundaries and limitations

- The live team runtime is blocked by T032 (T003/T015 SDK auth and T004 native Task policy). `team start/resume/shutdown` is an explicit blocked response, not a worker launch.
- `resume` is a truthful classification, not a dispatcher. It does not reconstruct a scheduler, claim a lock, validate a plan card or evidence, or start a worker; those require the runtime integration that remains blocked.
- Goal mutations are not exposed through free-form CLI input. `NodeGoalStore` remains the typed API and no caller-role authorization is added by this CLI.
- Run status reads the materialized snapshot, not the journal. A stale snapshot is reported by its revision/hash; it is not silently rebuilt because journal opening can repair a corrupt tail.
- Path checks reject symlinks, junctions and non-files at each inspected level, but lstat/read is not atomic against a concurrent local attacker. The CLI is a local operator surface, not a security sandbox.
- Only Windows 11 was executed. Linux/macOS path, signal and executable behavior remain T059.
- No live model, worker, source edit, publish or push is exercised.
