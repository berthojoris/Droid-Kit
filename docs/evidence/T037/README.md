# T037 — UltraQA validator loop

Status: **VERIFIED for the core command-validator and UltraQA contract.** The CLI flag surface, production remediation adapter, interactive runner and workflow wiring remain T046/T032. This evidence does not claim a live model repair, a live Autopilot/Ultragoal QA phase, or Linux/macOS execution.

## Scope

- `packages/core/src/platform/command-validator.ts`: real argv command validator with canonical cwd containment, timeout/abort/output caps, and evidence construction.
- `packages/core/src/ultraqa/`: strict request/result schemas, the bounded `UltraQa` loop, repair/cleanup ports and typed boundary error.
- `packages/core/src/domain/primitives.ts`, `domain/evidence.ts`, `ports/validator.ts`, `evidence/registry.ts`: root-relative `.` working directory support shared by specs and evidence.
- `packages/core/src/platform/index.ts` and `packages/core/src/index.ts`: public exports.
- Tests: `packages/core/test/ultraqa/command-validator.test.ts` and `packages/core/test/ultraqa/ultraqa.test.ts`.

## Contract

1. A request names a run context, one or more validator entries and optional flags. Each entry carries a documented flag, an adversarial scenario and a shell-free argv spec. Duplicate validator ids and duplicate flags are rejected. If flags select no entry, the request is invalid.
2. The 11-scenario matrix is always reported. `requireScenarioCoverage` is explicit; when true, a missing scenario blocks before a command is spawned. Coverage does not imply that a scenario's assertions are meaningful; the caller owns the fixture.
3. `CommandValidator` resolves the spec's cwd against the worktree, accepts either separator, canonicalises both paths and rejects a symlink/junction escape. `.` is the root-relative directory. It executes `argv[0]` with the remaining entries as argv and `shell: false`. A non-normal outcome is not a pass: timeout and output-cap are `fail` with a fixed note and no fabricated exit code; a missing executable is `unknown`; an abort throws the stable `aborted` port error.
4. Status is derived from the process exit, never stdout/stderr. A zero exit is required for `pass`; `expectedExitCodes` can tolerate another code for classification, but a non-zero exit remains `fail` because goal completion rejects a non-zero passing record. Raw output is capped and discarded. Evidence records the argv, cwd, run/task/plan/base/result binding, timestamps and a fixed note, with no transcript.
5. `UltraQa` accepts only schema-valid evidence with a unique evidence id and exact run, plan revision, repo base, task/result commit, argv and cwd binding. A pass from an unbound or malformed record blocks the cycle. A repeated evidence id invalidates both the earlier same-cycle record and the duplicate, so neither remains green.
6. Only evidence with status `fail` enters repair. `unknown`, `blocked`, invalid evidence and adapter exceptions block and never become green. A repair outcome of `repaired` permits another cycle; `no-change`, `blocked`, an exception, an invalid shape or no repair adapter stops.
7. Cycles are hard-bounded at five (default five). Repair is called only while a cycle remains. A validator that passed in an earlier cycle and fails in a later cycle is recorded as flaky; a run cannot finish passed with a non-empty flaky set.
8. Cleanup is invoked exactly once after every valid run, including pass, failure and abort. A cleanup rejection blocks an otherwise passing result. The core itself does not clean source, worktrees or processes; those adapters own that behavior.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Flags select validators | `selects only the requested validator flags`; the unselected build validator would fail if called |
| Hostile matrix is explicit | `passes a covered hostile scenario matrix and cleans up once` and `blocks a matrix gap before executing any validator`; both use all 11 canonical scenarios |
| Duplicate ids/flags and empty selection rejected | `rejects malformed requests, duplicate ids and an empty flag selection` |
| Command is argv-only and hostile input is literal | `passes hostile argv entries literally without a shell`; semicolons and shell metacharacters remain one argv entry |
| Root cwd and separator portability | command tests use `cwd: '.'`; `resolves either separator against the checkout root` uses a backslash path, which would fail without normalization on POSIX |
| Real pass/fail from exit code | `derives pass from the exit code and returns bound evidence`, `does not trust success text when the command exits non-zero`, `keeps an expected non-zero exit failing for goal evidence` |
| Timeout cannot be green | `reports a timeout as a failed run without an exit code` and `does not report a real command timeout as green` |
| Output cap cannot be green | `reports an output-cap termination as failed, not green` |
| Missing command is unknown | `reports a command that cannot start as unknown` |
| Abort and cwd escape rejected | `rejects a pre-aborted signal and a cwd that resolves outside the checkout`; `stops an in-flight abort and still cleans up temporary data` |
| Evidence binding and invalid evidence | `blocks unbound or invalid evidence instead of trusting a pass string`; checks run, plan/base/task/commit, argv, cwd and duplicate ids; both duplicate owners are failed |
| Adapter errors do not leak or pass | `blocks an adapter exception without exposing its text`; result contains a fixed origin/status only |
| Unknown/blocked evidence cannot pass | `blocks when a validator returns a non-passing unknown result` |
| A real fixture failure is repaired | `repairs a real fixture failure through a real command validator`: first cycle exits 1, repair writes `fix.txt`, second cycle exits 0 |
| Repairs are bounded | `stops at five cycles even when repair keeps claiming a fix`; five cycles, four repair calls, last cycle `not-attempted` |
| No change and blocked repair stop | `does not rerun a failure when repair makes no change`; `blocks when the repair adapter reports blocked` |
| Flaky pass-then-fail is not green | `does not turn a pass-then-fail flaky validator green`: final cycle passes, result remains failed and names `val-a` |
| Cleanup failure blocks | `a cleanup failure blocks an otherwise passing run` |
| Cleanup on abort | `stops on an already aborted signal and still cleans temporary data`; cleanup receives `aborted: true` |

## Gates

- Targeted `pnpm exec vitest run packages/core/test/ultraqa`: 2 files, 31 tests passed, exit 0.
- Full `pnpm test -- --maxWorkers=4`: 65 files and 770 tests passed, 1 file with 7 opt-in cases skipped (`node-git`), exit 0.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm check:plugin` and `pnpm verify:plugin`: exit 0. The generated bundle is current at 28 files and the manifest verifier accepts it.

## Independent review

Five independent read-only reviews covered the engine, the command/schema adapter, the tests, repository conventions and additions.

- Fixed: a pass could contradict its own exit code or failed test count. Passing evidence now requires exit 0 and zero failed tests.
- Fixed: invalid/exception outcomes could be named flaky. Only an evidence `fail` after an earlier pass is flaky.
- Fixed: a green result schema accepted failed cleanup, a non-empty flaky set or no cycles. A refinement now rejects all three.
- Fixed: duplicate evidence ids left the first record green. Both same-cycle records are now invalidated.
- Fixed: a non-zero `expectedExitCodes` value produced a green record that goal completion rejects. Only a zero exit can pass; the schema documents the narrower contract.
- Fixed: a backslash cwd resolved literally on POSIX. Both separators now resolve to checkout-relative segments.
- Fixed: the validator's output cap reused the name of a different exported default. It is now a private, distinct constant.
- Fixed: tests derived the canonical matrix from the implementation, asserted duplicate ids for the wrong reason, missed task/commit/argv/cwd bindings, and used short real-command timeouts. Fixtures are pinned, bindings are explicit, and command timeouts are 60 seconds.
- Retained: `cleanup.status` and `reason: cleanup-failed` overlap by design so a consumer can read either the structured state or the summary; the result refinement keeps them consistent. `coverage.covered` is part of the public report even though the engine reads `missing`. The repair input's `cycle` is redundant with its failures but makes the adapter contract explicit. These are API clarity choices, not duplicated state machines.
- Retained: `UltraQa` has no production caller until T046 wires the CLI; the public export makes the T037 contract reviewable and testable before that binding. No live model repair, PTY, Linux/macOS or Autopilot QA phase is claimed.

## Boundaries and limitations

- Core API only. `/omd-ultraqa` remains `NOT BUILT` in the parity matrix until the T046 CLI binds flags, command discovery, cleanup and a real repair adapter.
- `interactive` is a selector in the core contract, but the current command adapter has no TTY/stdin interaction; a PTY interactive runner remains T046.
- The core cannot prove a repair adapter actually changed source, that a fixture is a toy rather than production, or that a command does not write outside its cwd. Command specs are trusted input and must be bound to an authorized workspace by the caller.
- Cleanup is trusted to be bounded; the core adds no cleanup deadline. A cleanup adapter that never resolves holds the run, as does a validator that ignores the abort signal.
- Evidence status is accepted from the validator adapter; the command adapter derives it from exit state, but the engine cannot prove a third-party adapter's semantics. It does enforce context binding and uniqueness.
- Only Windows 11 was executed. Linux/macOS path/cwd and process behavior remain T059.
- No model turn, source edit, worktree, publish or push is exercised by this evidence.
