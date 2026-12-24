# T047 — Mission runner

Status: **VERIFIED for the bounded mission core and plan/control CLI.** Live mission execution is intentionally blocked until the T032 engine binding; this evidence does not claim a live model turn, a live worker, a source edit or a non-dry mission run. Implementation commit: `b673ce0`. Windows 11 and Ubuntu WSL2 were executed for this receipt at that commit; macOS was not run.

## Scope

- `packages/core/src/mission/types.ts`: canonical mission, task, evidence, status-view and plan schemas; task/input/prompt bounds; case-insensitive task-id uniqueness.
- `packages/core/src/mission/parse.ts`: strict JSON and Markdown checklist parsing, ordered task derivation, continuation prompts, checked-item rejection and generated `Tnnn` ids that avoid explicit ids.
- `packages/core/src/mission/store.ts`: `.omd/missions/<missionId>/mission.json`, exact input and SHA-256 fingerprint, revision-fenced atomic updates, mission lock acquisition, approval, manual mark/rerun reconciliation, status view and `evidence/<taskId>-<attempt>.json`.
- `packages/core/src/mission/runner.ts`: ordered execution through an injected executor, approval gate, dry-run, mission lock, attempt checkpointing, cancellation/deadline handling, evidence and terminal settlement.
- `packages/core/src/mission/errors.ts` and `index.ts`: typed errors and exports.
- `packages/cli/src/mission.ts` and `packages/cli/src/index.ts`: `omd mission` dispatch for plan, status, approve, dry-run run/resume, mark and rerun.
- `packages/core/test/mission/mission.test.ts`: 22 tests.
- `packages/cli/test/mission.test.ts`: 8 tests.
- `docs/CLI_AND_CONFIG.md`, `docs/ARCHITECTURE.md`, `docs/PARITY_MATRIX.md` and `TASK.md`: mission contract and status.

## Contract

1. `plan` reads one regular input file inside the absolute project root. Relative file paths resolve against the project; symlinks, non-files, paths outside the project, inputs above 262,144 bytes, NULs, checked Markdown items, duplicate ids and malformed JSON are rejected. The CLI opens the resolved file with `O_NOFOLLOW`, checks the open handle, and checks the resulting byte length. Format is inferred only from `.json`, `.md` or `.markdown`; an explicit `--format` overrides the extension. `--project` defaults to the current working directory.
2. The store creates `.omd/missions/<missionId>/` exclusively and writes the exact input text, its SHA-256, the format, the title and ordered tasks atomically. Loading re-reads the record schema, checks the project and mission id, re-hashes the exact input, re-parses it, and compares every task id, title and prompt. It rejects a record with more than one running task or a symlinked state path. Ids are unique case-insensitively so Windows and default macOS filesystems cannot collide evidence filenames.
3. JSON input is strict: `schemaVersion: 1`, at most 100 tasks, unique ids, and a required title with an optional prompt. Markdown uses `# Title` and unchecked `- [ ] Title`/`* [ ] Title` items; only `Tnnn:` is an explicit id, so natural-language titles such as `Fix: crash` stay titles. Indented lines become additional prompt text.
4. The runner requires prior approval, returns completed work as a no-op, refuses to continue while any failed or blocked task remains, and requires an explicit rerun for that task. It executes pending tasks sequentially under a stable mission UUID lock derived from the mission id. It checkpoints the task running with its incremented attempt, races the executor against cancellation plus a bounded deadline, writes evidence, then persists the result. A failed/blocked result stops the batch; a timeout persists a failed task and `lastError: "timeout"`; cancellation persists the active task blocked and the mission cancelled. Completion is recorded only when every task is completed or skipped; any remaining work blocks the mission. A transition or evidence-write failure is settled best-effort as blocked instead of leaving the mission permanently running.
5. `mark` and `rerun` derive the mission status from every task rather than mark order: all terminal work completes; any failed work is failed; otherwise any blocked work is blocked; a cancelled mission stays cancelled until it is terminal. Completed tasks cannot be changed or rerun. Approve, mark and rerun acquire the mission lock inside the store, so a concurrent runner or manual mutation fails busy instead of silently losing an update.
6. The CLI prints ids, titles and statuses but no generated prompt text. `--dry-run` is accepted only for `run`/`resume`; flags that do not belong to the selected action are input errors. Non-dry `run`/`resume` exits `3` before any lock or state write with the T032 blocker. JSON errors go to stderr with exit `1` for state/IO, `2` for invalid input, `3` for blocked/not found, `4` for cancelled and `7` for ambiguous/busy; ambiguous errors include the candidate ids.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Ordered Markdown and JSON plans preserve exact input | `parses an ordered Markdown checklist with continuation prompts`; `accepts explicit JSON ids and generates missing ids without collisions`; `persists the exact input, ordered tasks and fingerprint` |
| Natural-language titles are not mistaken for ids | `keeps natural-language colons in Markdown titles` |
| Duplicate, checked, malformed and oversized input is rejected | `rejects checked items, duplicate ids and malformed input`; `rejects an oversized input before creating mission state`; `reports malformed input without creating mission state` |
| Input containment rejects symlinks and outside paths | `keeps status reads side-effect free and rejects unsafe input paths` covers an outside file (exit 2), a symlink inside the project (exit 2) and no state creation |
| Tampered state fails closed | `rejects a tampered input fingerprint and a mismatched parsed plan` |
| Blank approval cannot satisfy the gate | `rejects a blank create-time approver without writing state` |
| Dry-run does not execute or mutate | `lists a dry run without mutating the record or executing a task`; the CLI asserts the same via `plans, approves, lists a dry run, and blocks live execution` |
| Approval is required and idempotent | `requires approval and then executes every pending task in order`; `requires approval` assertion runs before approval |
| Task order and completion are sequential | `requires approval and then executes every pending task in order` |
| Failed work stops the batch and cannot rerun completed work | `stops at a failed task, records evidence, and never reruns a completed task`; `reruns only an explicitly failed task and keeps completed work immutable` |
| Cancellation is safe and resumable only by explicit intent | `records a cancellation and resumes pending tasks after an explicit run` verifies blocked evidence, explicit rerun and a completed second run |
| Deadline cannot leave the runner waiting forever | `fails a mission whose task exceeds its deadline` uses an executor that ignores its signal |
| Per-attempt evidence is revision-bound | `writes revision-bound evidence for every attempt`; `binds evidence to the exact mission, task and attempt` |
| Manual status is order-independent and preserves failure | `derives the mission status from every task, not from mark order`; `marks skipped tasks and rejects unsafe manual transitions` |
| An unresolved task never relabels the mission running | `does not leave a mission running when it refuses an unresolved task` |
| A persistence failure settles a running mission | `settles a running mission when evidence writing fails` |
| A second writer is busy, not silently merged | `reports a held mission lock and releases it for the next runner`; `locks manual mutations against a concurrent runner` |
| CLI action flags are validated and reads stay readonly | `rejects flags that do not belong to the selected action`; `keeps status reads side-effect free and rejects unsafe input paths` |
| Ambiguous selection reports candidates | `resolves a prefix and rejects an ambiguous or missing mission` checks exit `7` and an array of candidates |
| Plan approval, help and resume dry-run alias are reachable | `supports plan approval, help, and the resume dry-run alias` |
| The non-dry CLI is an explicit blocker, not a fake run | `plans, approves, lists a dry run, and blocks live execution`; `plans ... blocks live execution` check exit `3` with `error.code: blocked` |

## Gates

- Targeted `pnpm exec vitest run packages/core/test/mission packages/cli/test/mission.test.ts`: 2 files, 30 tests passed.
- Full `pnpm test -- --maxWorkers=4`: 70 files passed, 1 skipped; 878 tests passed, 7 skipped, exit 0. The skipped `packages/core/test/worktrees/node-git.test.ts` is the existing opt-in Git integration suite.
- Windows 11, Node 24: `pnpm format:check`, `pnpm lint`, `pnpm typecheck`: exit 0.
- Windows 11, Node 24: `pnpm build`: exit 0, generated 28 plugin files.
- Windows 11, Node 24: `pnpm check:plugin`: exit 0, plugin bundle current (28 files).
- Windows 11, Node 24: `pnpm verify:plugin`: exit 0, manifest valid.
- Ubuntu WSL2 (ext4), Node 24.24.0, pnpm 11.24.0, from a clean worktree at `b673ce0`: targeted mission suite 2 files, 30 tests passed (8 CLI + 22 core), exit 0.
- Ubuntu WSL2 at `b673ce0`: full `pnpm test -- --maxWorkers=4` produced 70 files passed and 1 file with 7 opt-in tests skipped; 878 passed, 7 skipped, exit 0.
- Ubuntu WSL2 at `b673ce0`: `format:check`, `lint`, `typecheck`, `build`, `check:plugin` and `verify:plugin` exit 0; bundle current at 28 files.

## Independent review

Two read-only independent reviews were run against the mission core and CLI before the final gates. The core review found one P1 and several P2/P3 issues; the CLI review found one P2 and several P3 issues. All actionable findings were fixed and covered by tests:

1. A mission with an unresolved failed/blocked task could transition to running and then throw, leaving the record permanently running. The runner now preflights task states before transition and after lock reacquisition, and settles a running mission as blocked on an unexpected transition/evidence failure. Regression: `does not leave a mission running when it refuses an unresolved task` and `settles a running mission when evidence writing fails`.
2. `mark` derived mission status from mark order and could downgrade a failed mission to planned. It now derives status from the complete task set and preserves failure/blocked status. Regression: `derives the mission status from every task, not from mark order`.
3. Manual approve/mark/rerun were read-modify-write outside the lock. The store now acquires the mission lock for each mutation; a concurrent writer gets `busy`. Regression: `locks manual mutations against a concurrent runner`.
4. Task ids differing only by case could collide evidence filenames on Windows/macOS. Parser, record schema and generated-id reservation now fold case for uniqueness. Regression: the case-insensitive rejection in `rejects checked items, duplicate ids and malformed input`.
5. A cancellation that arrived after an executor returned a successful result could rewrite that task as blocked. The runner now treats a returned result as the race winner and only applies cancellation/timeout when the executor race rejects. The cancellation test now verifies the explicit rerun path and completed second run.
6. Markdown `Word:` prefixes were treated as ids and could reject legitimate titles or silently truncate them. Only `Tnnn:` is explicit now. Regression: `keeps natural-language colons in Markdown titles`.
7. A blank create-time `approvedBy` bypassed the approval validation. The create schema and record schema reject blank values and trim the stored approver. Regression: `rejects a blank create-time approver without writing state`.
8. The CLI accepted `--dry-run` on mutating actions and ignored `--approve` on status. Per-action option validation now rejects these with exit `2` before mutation. Regression: `rejects flags that do not belong to the selected action`.
9. Ambiguous JSON errors dropped the candidate ids. `MissionError` now carries candidates and the CLI emits them. Regression: `resolves a prefix and rejects an ambiguous or missing mission`.
10. Directory/symlink input paths returned state-invalid (`1`) instead of invalid input (`2`). They now return `2`, and the input is read from an `O_NOFOLLOW` handle whose stat and bytes are checked. Regression: `keeps status reads side-effect free and rejects unsafe input paths`.

The audit also verified the lock takeover classification, the bounded deadline race, schema/fingerprint validation, evidence filename sanitization, prompt-free error messages and the current test assumptions. Retained low-severity boundaries are recorded below rather than silently claimed fixed.

## Boundaries and limitations

- Live execution is blocked by T032 (T003/T015 SDK auth and T004 native Task policy). The CLI exits `3` for non-dry `run`/`resume`; the core runner is exercised only with an injected executor. No live model, Droid session, worker, source edit, publish or push is exercised.
- The executor port is trusted. The deadline race bounds the runner's wait and records a failed/blocked task, but it cannot prove that an adapter which ignores its signal stopped its own process. A later explicit rerun could duplicate such an adapter's side effects. The live adapter must own and terminate its process; this is T032 integration work.
- Mission input is deliberately stored verbatim in project-local `.omd` state, including prompt text, because resume must re-parse the exact input. The CLI prints titles, never generated prompt bodies, and errors never embed prompts; the state directory itself is not encrypted and must be protected by the host. Evidence contains status, attempts, timestamps, exit code and a bounded executor summary, not prompt text.
- The input path is re-resolved and opened with `O_NOFOLLOW`, then checked through the open handle, which narrows the final-component symlink race. Intermediate-directory replacement or a platform that ignores `O_NOFOLLOW` remains a local TOCTOU boundary; this is an operator CLI, not a security sandbox.
- Mission records and evidence are lifecycle evidence, not host permission. Approval is a local gate; the live engine remains responsible for all Droid permission, organization and autonomy decisions.
- Windows 11 and Ubuntu WSL2 were executed for this receipt. macOS path, lock, signal and evidence-name behavior is not claimed by this receipt and remains part of T059.
