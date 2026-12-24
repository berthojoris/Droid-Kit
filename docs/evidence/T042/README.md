# T042 — Performance goal evaluator

Status: **VERIFIED for the core repeated-trial evaluator, canonical artifact store and native performance skill.** A production benchmark-command probe, goal-ledger binding and CLI execution surface remain future wiring. This evidence does not claim a live plugin invocation or a real benchmark command.

## Scope

- `packages/core/src/performance/types.ts`: strict contract, environment, sample, workload, metric, sampling, baseline, candidate, comparison and result schemas; typed probe/store ports.
- `packages/core/src/performance/digest.ts`: canonical contract, workload, baseline-payload and result-payload digests.
- `packages/core/src/performance/stats.ts`: ordered summary statistics, nearest-rank p95, relative noise and aggregate selection.
- `packages/core/src/performance/engine.ts`: bounded `PerformanceGoal.captureBaseline`/`evaluate`, environment-drift rejection, noise gates, regression budget, blocked-on-uncertainty and artifact verification.
- `packages/core/src/performance/node-store.ts`: canonical `.omd/performance/<runId>/baseline-<sha256>.json` and `result-<sha256>.json` writes with root/path/symlink checks, atomic writes and read-back verification.
- `packages/core/src/performance/skill.ts`: original `omd-performance-evaluator` skill and `/omd-performance-goal` command text.
- `packages/core/src/performance/index.ts` and `packages/core/src/index.ts`: public exports.
- `packages/core/src/platform/atomic-write.ts`: optional abort signal checked before the final rename.
- `packages/core/src/plugin/bundle.ts`: generated skill and command surfaces; bundle now has 32 files and 25 named surfaces.
- `packages/core/test/performance/performance.test.ts`: 32 performance cases.
- `packages/core/test/plugin/bundle.test.ts` and `tests/e2e/plugin-bundle.test.ts`: generated paths, names, tool vocabulary and packaged manifest checks.
- `docs/CLI_AND_CONFIG.md`, `docs/WORKFLOWS.md`, `docs/ARCHITECTURE.md`, `docs/PARITY_MATRIX.md` and `TASK.md`: contract, built status and evidence.

## Contract

1. A performance contract binds a canonical run context, workload id, checkout-relative cwd, argv and optional fixture digest, metric name/unit/direction/aggregate, a regression ratio, a noise limit, 0-10 warmups, 5-30 samples and an optional bounded deadline. The metric value must be positive.
2. `captureBaseline` runs every warmup and sample through an injected probe. Each probe input receives its own structured clone of the contract, so a probe cannot mutate the digest source. Every sample carries an environment; the engine rejects any drift within the run and stores the single common environment.
3. Statistics are deterministic: sorted min, median, nearest-rank p95 and max, with `noiseRatio = (max-min)/median`. The declared aggregate is one of `min`, `median`, `p95` or `max`.
4. The baseline record contains the contract digest, workload digest, samples, summary statistics, environment, measurement time and a verified artifact. The artifact must match the canonical payload SHA-256 and, when present, its byte size.
5. `evaluate` revalidates the contract and workload digests, artifact hash/size, sample count and recomputed statistics before using a baseline. A noisy baseline is blocked before any candidate sample is spent.
6. Candidate noise, environment mismatch, invalid samples, probe failures, caller aborts and deadlines are blocked. A measured regression beyond `maxRegressionRatio` is `fail`, not `blocked`, and may omit an artifact if the store itself fails.
7. A pass requires a within-budget candidate, a digest- and size-verified result artifact and the measured record. A pass whose artifact cannot be written is converted to `blocked/artifact-failed`; no pass can be returned from a missing or unverified artifact.
8. A blocked verdict is written through the same store when possible, so noisy, failed or aborted runs leave durable evidence. If that evidence write fails, the blocked verdict is still returned without an artifact; a failed evidence write never changes the verdict. An `artifact-failed` verdict is not retried against the already-failed store.
9. Artifact writes are bounded by a validated per-write deadline. The store receives an abort signal; `writeFileAtomic` checks it before the final rename. A committed write that races with the deadline is already atomic, so the engine can return a bounded blocked verdict rather than waiting forever.
10. `NodePerformanceStore` validates the project root with `lstat`, rejects symlinks and escapes on every parent segment, tolerates a concurrent `EEXIST` directory creation, writes canonical JSON without a trailing newline, reads the bytes back and returns the matching hash. Artifact names include the content digest, so repeated evaluations in one run cannot overwrite earlier history and an identical retry is idempotent. When the store exposes `projectRoot`, the engine requires it to match the contract root.
11. The generated skill is original, user-invocable and scoped to a measurement contract. It names the canonical `Execute` tool, the 0-10 warmup and 5-30 sample bounds, noise, regression, digest and blocked-on-uncertainty rules. The command loads the skill; neither surface is a host permission.
12. A fake probe and fake store exercise the contract; `NodePerformanceStore` is additionally exercised against real temporary directories. No production command probe, goal binding or CLI runner is claimed.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Repeated trials and deterministic statistics | `runs warmups and samples, then writes a digest-verified baseline artifact`; `computes ordered stats and nearest-rank p95 deterministically` |
| Invalid or non-positive samples fail closed | `rejects a short or non-positive sample set`; `blocks a non-positive or invalid sample` |
| Probe input cannot rewrite the measured contract | `does not let a probe mutate the contract used for the measurement digest` |
| A pass requires a measured, verified artifact | `passes a within-budget candidate only with a verified measured artifact`; removing the artifact makes the result schema fail |
| Regression is a measured fail, not a false blocker | `fails a regression beyond the contract without pretending it is a blocker` |
| Higher-is-better direction uses the same budget | `supports higher-is-better metrics with the same regression contract` |
| Noisy baseline stops before candidate work | `blocks a noisy baseline before measuring a candidate` |
| Noisy candidate blocks despite a good aggregate | `blocks a noisy candidate even when its aggregate is inside the regression budget` |
| Environment mismatch blocks | `blocks a candidate measured in a different environment` |
| Probe crash and invalid sample are distinct | `blocks a probe failure`; `blocks a non-positive or invalid sample` |
| Artifact failure cannot become a pass | `turns a result artifact failure into a blocked result, not a pass`; `blocks a result artifact with the wrong digest` |
| Blocked verdicts are durable evidence | `blocks a noisy baseline...` asserts a result artifact; `keeps a blocked verdict when the evidence write also fails` |
| Baseline integrity is rechecked | `blocks a baseline whose contract digest was changed`; `...artifact digest...`; `...artifact size...`; `blocks a baseline measured for a different workload`; `blocks a baseline with altered sample statistics`; `rejects a malformed baseline before measuring a candidate` |
| Deadlines and aborts are bounded | `blocks when the overall measurement deadline is reached`; `blocks a pre-aborted candidate without calling the probe`; `bounds an artifact write that never settles` |
| Artifact writes are atomic and canonical | `writes canonical baseline and result artifacts that the engine can verify`; `tolerates concurrent directory creation for the same run`; `refuses to write below a project root that is not a real directory`; `honors a pre-aborted artifact write signal` |
| Repeated evaluations preserve history | `keeps repeated evaluations in one run instead of overwriting history` |
| Store root cannot disagree with the contract | `rejects a store whose root disagrees with the contract project root` |
| The generated skill is original and actionable | `ships the performance evaluator skill and command without borrowed identity`; the skill uses `Execute`, not a foreign `Bash` tool name, and states the enforced 0-10/5-30 bounds |
| The packaged bundle has distinct native surfaces | bundle tests expect 32 files and 25 surface names; packaged E2E checks the two new paths and manifest validity |

## Gates

- Targeted performance + bundle + packaged-plugin tests: 3 files, 46 tests passed, exit 0 (`32` performance, `8` bundle, `6` packaged E2E) on Windows 11.
- Full Windows 11 suite: 72 files passed, 1 file with 7 opt-in Git cases skipped; 927 tests passed, 7 skipped, exit 0. A second run against the final idempotent-write fallback is recorded in the TASK receipt.
- `format:check`, `lint`, `typecheck`, `build`, `check:plugin` and `verify:plugin` exit 0; `build` regenerates 32 plugin files.
- Ubuntu 24.04 WSL2: **pending this T042 commit**; the T040 commit was green on Windows and Ubuntu. Linux results will be recorded in the TASK receipt and this file after the commit is checked out in the Linux worktree.
- macOS behavior is not claimed; T059 tracks the three-OS matrix.

## Independent review

Four read-only reviewers inspected the performance engine, store, skill, bundle, docs and repository conventions. All confirmed issues were fixed before verification:

1. **P2 — the generated skill used another harness's `Bash` tool name.** The captured Droid inventory and canonical role vocabulary name the shell tool `Execute`. The source now uses `Execute`, the bundle was regenerated, and the bundle test rejects `Bash`.
2. **P3 — the skill advertised only a sample minimum while the schema enforces a ceiling.** The skill now states 0-10 warmups and 5-30 samples, matching `performanceSamplingSchema` and the architecture document.
3. **P2 — repeated evaluations in one run overwrote `baseline.json`/`result.json`.** The Node store now names files by the canonical content digest. Different measurements remain distinct; an identical retry is idempotent. A regression test evaluates a pass and a regression in the same run and reads both artifacts.
4. **P2 — concurrent directory creation reported a healthy measurement as blocked.** `ensureDirectory` now treats `EEXIST` as success and still validates that the resulting path is a real directory inside the root. A concurrent-write test covers distinct records, and a same-content retry is idempotent. If a same-target write races, the store accepts the target only when its bytes equal the requested record.
5. **P3 — blocked verdicts left no evidence.** Blocked results are now written through the store when possible and returned without an artifact only when that evidence write fails. Tests cover a durable blocked artifact and a failed evidence write that keeps the verdict blocked.
6. **P3 — a timed-out artifact write could continue without cancellation.** The store port now accepts an abort signal; the engine passes the deadline signal through `writeFileAtomic`, which checks it before the final rename. A test observes the aborted store signal. A write that commits just before the deadline is already atomic, so the return remains bounded and the TASK receipt records the narrow commit-window limitation.
7. **P2 — comparison fields duplicated the verdict.** `thresholdValue`, raw `relativeChange` and `withinBudget` were removed. `status` is the sole pass/fail verdict, and `regressionRatio` is the normalized measured change used to derive it.
8. **P2 — a second artifact-write deadline helper duplicated the run deadline.** `writeWithDeadline` was removed; both measurement and artifact work now use the same `runWithDeadline` helper with an abort signal.
9. **P2 — probe error-code allow-lists were duplicated.** One `measurementReason` helper now classifies aborts, deadlines, environment mismatches and invalid samples for both collection and result mapping.
10. **P2 — the baseline payload restated every schema field.** The payload is derived from the parsed baseline with a property removal, so a future field cannot be silently dropped from the digest.
11. **P2 — the blocked-reason partition was a second hand-maintained list.** `RESULT_REASONS` is the single pass/fail/blocked partition used to build the reason enum and blocked set.
12. **P2 — the store root was a second, unchecked project root.** The store port exposes an optional `projectRoot`; the engine rejects a mismatch before probing, with a regression test.
13. **P2 — parity, TASK and evidence disagreed while the row was marked BUILT.** The TASK row, M5 status, evidence path and parity row are updated together before commit.

Retained after review:

- Per-sample environments and a stored statistics summary are intentional. The per-sample value detects drift inside a run; the stored summary is revalidated from samples before reuse and gives the artifact an auditable summary.
- The fake probe and fake store remain the contract test doubles. `NodePerformanceStore` is exercised against real directories, but no command probe, goal-ledger binding or CLI runner exists yet.
- The store root guard is optional so generic test stores still work; a production store must expose its root or be bound by its caller.
- An artifact write that commits at the same moment as the deadline can leave a valid file while the engine returns `blocked/artifact-failed`; the write is atomic and idempotently named, and the engine never claims that file as a pass.
- The evidence does not prove that a benchmark measured the requested work, that the baseline came from a different code revision or that the host was stable.

## Boundaries and limitations

- Core API and generated skill only. There is no production benchmark-command probe, goal-ledger binding or `/omd-performance-goal` execution runner; those remain future adapter/CLI work. The parity row's BUILT status refers to the generated native surface and tested core contract, not a live command.
- The probe and store are trusted seams. The core can verify the artifact bytes it receives, but cannot prove a store wrote a different file, that a benchmark is meaningful or that the environment is representative.
- `NodePerformanceStore` requires the caller to construct it with the contract's project root. The optional port property is checked when present; a generic store without a root is the caller's responsibility.
- A blocked result may omit an artifact when the evidence write fails. A pass never does.
- Only Windows 11 is executed for this receipt so far. Ubuntu validation and the final full-suite count are recorded after the T042 commit; macOS remains T059 work.
