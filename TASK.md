# TASK — Implementation backlog
Status reflects evidence recorded in `docs/evidence/`; a task is VERIFIED only when its acceptance row was exercised. ID Tnnn; update status (PENDING / IN_PROGRESS / BLOCKED / VERIFIED / COMPLETE), owner, evidence link, changed files, commit, notes on each item. Dependency numbers refer to task IDs. 'All core' means completion of relevant M1–M6 runtime items. Each row has concrete acceptance; separate additional subtasks without renumbering.

M0 status: T001, T002, T005, T006 VERIFIED; T003 BLOCKED (SDK credential); T004 BLOCKED (hook host/policy limits). Full M0 gate is not passed. See `docs/evidence/M0/STATUS.md`.

M2 status: the clean-install and native-capability gate passed; T015 remains BLOCKED on live SDK auth, so the full M2 task set is not complete. See `docs/evidence/M2/README.md`.
M3 status: T023, T024, T025, T026, T027 and T028 are verified and the M3 planning gate is passed for the documented scope. See `docs/evidence/M3/README.md`.
M4 status: T029, T030, T031, the core T033 integration leader, the core T034 ultragoal orchestration and the core T035 autopilot orchestration are verified. T032 implements and contract-verifies the worker runtime, mailbox and both lanes, but remains BLOCKED on the live SDK/native Task gates (T003/T015 and T004); T036 and the full M4 gate remain pending. T034 uses injected `TeamBridge` and `GoalFinalGates` contracts; T035 uses injected interview/plan/execute/QA phases. No production T031/T033 binding exists yet. See `docs/evidence/T029/README.md`, `docs/evidence/T030/README.md`, `docs/evidence/T031/README.md`, `docs/evidence/T032/README.md`, `docs/evidence/T033/README.md`, `docs/evidence/T034/README.md` and `docs/evidence/T035/README.md`.

| ID | Req | Depends | Task | Implementation | Acceptance/evidence | Status |
|---|---|---|---|---|---|---|
| T001 | R03,R19 | — | Discovery & version pin | Capture sanitized help, SDK types, supported Node/OS, exact repo baseline; build compatibility manifest | CLI/version/help fixture + actual SDK compile; model availability explicitly recorded | VERIFIED |
| T002 | R01 | 001 | Native plugin POC | Build minimal factory manifest, skill, read-only droid and hook in scratch marketplace | Install/discover/execute/uninstall in isolated authorized profile; no existing config loss | VERIFIED |
| T003 | R03,R04 | 001 | SDK POC | Verify own auth session, types, streaming, interrupt, tool scoping and reasonings | Actual bounded read-only smoke or explicit live blocker; cancel and unknown model tests | BLOCKED |
| T004 | R05,R20 | 001 | Hook and OS POC | Probe actual payload events, scope, Stop block, cancellation, plugin root on Windows/Linux | Fixtures from documented forms plus real test when authorized; user cancel not relaunched | BLOCKED |
| T005 | R19 | 001 | Source & license | Pin OMX commit/tag, verify notices/third-party assets, Droid docs links and task coverage | Baseline manifest with hashes and license inventory; no unreviewed upstream code | VERIFIED |
| T006 | R19 | 001,005 | Scaffold | Monorepo, tsconfig, pnpm lock, lint, test, build scripts and CI mocks | Fresh frozen install, typecheck, lint, build all pass | VERIFIED |
| T007 | R05 | 006 | Domain schemas | Zod run/task/event/agent/evidence/plan/config types, schema versions | Invalid payload rejected; migration fixtures validated | VERIFIED |
| T008 | R05 | 007 | Journal | Append event + fsync, atomic snapshot, replay, corrupt tail quarantine | Crash before/after append, partial tail, duplicate ID tests | VERIFIED |
| T009 | R05,R17 | 008 | Lock/lease | Single writer, compare revision, fencing and heartbeat, safe orphan recovery | Concurrent writer race, stale claim, PID reuse tested | VERIFIED |
| T010 | R20 | 007 | Policy and budgets | Run/task deadline, max turns/attempts/concurrency, model cost unknown, tool allowlists | Budget cap blocks work, cancellation wins, org denied not retried unsafe | VERIFIED |
| T011 | R17,R20 | 006 | Process and path ports | Spawn argv shell:false, canonical path/realpath, symlink/junction checks, tracked tree cancellation | Windows paths/spaces/unicode, injection, only own PID termination | VERIFIED |
| T012 | R04 | 007,010 | Config and routing | Explicit role/tier config, native capabilities and inherit, approved fallback | Unsupported ID/effort yields blocker; resolved config redacted | VERIFIED |
| T013 | R05,R09 | 008 | Evidence registry | Artifact digest, immutable validation record and revision-bound reviewer receipts | Stale source or missing artifact rejected; no self-approval | VERIFIED |
| T014 | R05 | 007,008 | Facade ports | Engine, State, Validator, Git, Clock and notification ports; fake implementations | Dependency graph enforced, tests use fake clock/engine | VERIFIED |
| T015 | R03 | 003,014 | SDK adapter | Map actual tested SDK methods/events; own session lifecycle, cwd, scoped tools, cancellation | Live smoke and mock contract; result prior to worker end not complete | BLOCKED |
| T016 | R03 | 001,014 | Exec adapter | Safe argv, JSON stdout and JSON-RPC negotiation; session resume/exit codes | Malformed/truncated/timeout result handled; parity with SDK where supported | VERIFIED |
| T017 | R01,R04 | 012,014 | Role generator | Canonical agent catalog, YAML droid frontmatter/policies, model validation, merged roles | Every active/internal role discovered; read-only agent cannot edit | VERIFIED |
| T018 | R01,R06 | 002,017 | Plugin bundle | Generate manifest skills/commands/droids/hooks/styles/runtime from catalog | Packaged fixture loads, no name collision and no TS runtime needed | VERIFIED |
| T019 | R01,R20 | 004,008,010,018 | Hook bridge | Event schemas, session correlation, bounded continuation, no unowned side effects | Malformed hooks, re-entry, concurrent hooks and user stop verified | VERIFIED |
| T020 | R02 | 011,018 | Setup/merge | User/project scope, dry run, managed blocks, backups, persisted merge policy, idempotence | Existing AGENTS/settings and dirty managed regions preserved | VERIFIED |
| T021 | R02,R19 | 020 | Update/uninstall | Version checks, owned registry, no legacy overwrite, recovery policy | Uninstall preserves user assets; rollback from failed upgrade verified | VERIFIED |
| T022 | R03,R13 | 015,016,020 | Doctor & smoke | Read-only checks, real auth smoke optional, probe model, worktree and hooks, report false-green | Static pass + simulated auth fail stays not-ready; scope mismatch diagnosed | VERIFIED |
| T023 | R06 | 007,018,019 | Deep Interview | Question loop, profiles, heuristic ambiguity score, pause/resume, spec artifact | User flow in parent, cap reached unresolved, no source edits | VERIFIED |
| T024 | R06 | 023 | Plan | Direct/interview/review, acceptance and paths, write plan artifacts | Standalone plan ends no edits; invalid criteria rejected | VERIFIED |
| T025 | R06 | 017,024,013 | Ralplan | Planner Architect Critic sequential, revision evidence, interactive/advisory/deliberate | Reject stale receipts, critic rejection forces revision, advisory no execute | VERIFIED |
| T026 | R06,R11 | 017,024 | Best practice | Official sources, source quality, dated evidence and handoff | Citations verified; malicious external instructions treated as data | VERIFIED |
| T027 | R12 | 017 | Analyze | Read-only ranked evidence, file/line and unknowns | Diff unchanged, inferences labelled | VERIFIED |
| T028 | R06 | 023,025,026 | Planning conformance | End-to-end plan card review, branch policy and CLI tests | Independent plan receipts validated and missing approval blocks | VERIFIED |
| T029 | R07 | 008,013,028 | Goal manager | DAG import, steer, checkpoint, immutable revisions, strict final gates | Invalid DAG/stale evidence rejected; resume from partial goal | VERIFIED |
| T030 | R08,R17 | 011,014 | Git worktrees | Pinned base, generated safe names, dirty repo preservation, scope diff checks | Conflict/dirty base/junction fixture, no unauthorized stash | VERIFIED |
| T031 | R08 | 009,010,029 | Scheduler | Topological ready queue, priorities, leases, retries/backoff and budget | Random DAG, dependency failure, concurrency cap property tested | VERIFIED |
| T032 | R08 | 015,016,030,031 | Worker runtime | SDK isolated lane/native Task read-only bridge; ACK, mailbox, heartbeat/report | Contract flow: both lanes report and the leader completes; stale reaped; own handles only. Live SDK/Task blocked (T003/T015, T004) | BLOCKED |
| T033 | R08,R09 | 013,030,032 | Integration leader | Verify scope/base, integrate serialized patches, independent aggregate tests | Contract plus real Git: a committed result is not mistaken for a dirty tree, dirty workers and conflicts block, rollback prevents completion without a passing aggregate gate, and a cold adapter cannot adopt the owned checkout. Live worker lane remains blocked by T032. | VERIFIED |
| T034 | R07 | 029,031,033 | Ultragoal | Goal loop, strict mode, team bridge, final cleanup/review gates | Multiple stories resume, incomplete reviewer/evidence cannot close | VERIFIED |
| T035 | R07 | 023,025,034,019 | Autopilot | Parent phase ownership, handoffs, replan when evidence invalidates plan | Core contract: mandatory interview->plan->execute->QA, real spec/plan/goal fixtures, bound QA, bounded replans with no-progress guards; production phase drivers remain injected. E2E spec->review->execution->QA; no skipped phase or infinite loop | VERIFIED |
| T036 | R05,R08,R20 | 019,032,034 | Cancel/recovery | Cancel flag, interrupt own workers, terminal state, resume reconcile | User stop, expired owner, crash, ambiguity and double launch tested | PENDING |
| T037 | R09 | 013,032 | UltraQA | Validator flags, hostile fixture matrix, max five cycles, cleanup | Real fixture failure repaired, timeout and flaky scenario not false green | PENDING |
| T038 | R09 | 017,013,033 | Code review | Read-only independent architecture and code review, findings and exact SHA, optional PR draft | Diff changed invalidates review; publish requires explicit permission | PENDING |
| T039 | R09 | 037,038 | Anti-slop cleaner | Targeted behavior-preserving cleanup, before/after tests, reject unrelated edits | Regression rolled back own changes, evidence retained | PENDING |
| T040 | R10 | 017,024 | Design skill | Canonical DESIGN.md and interaction/accessibility guidance | Owned design documented, no unsupported content copied | PENDING |
| T041 | R10 | 034,037,040 | Visual Ralph | Reference consent, Playwright diff and semantic checks, visual budget, design tokens | Reproducible screenshot fixture; masks/threshold justified; denied reference blocked | PENDING |
| T042 | R09 | 029,037 | Performance goal | Baseline metric evaluator, repeated trials, regression gate | Noise/benchmark fail blocks; pass requires measured artifact | PENDING |
| T043 | R11 | 023,026,029 | Autoresearch | Validator script or independent architect mode, citations and artifacts | No self-certification; fail/unknown validator blocked | PENDING |
| T044 | R12 | 011,017 | Git-master | Read-only advice, scoped local commits and approval for rewrite/push | Dirty state and remote publish consent tested | PENDING |
| T045 | R12,R20 | 011,012 | Ask advisor | Opt-in local provider discovery, explicit scope, artifact and cost guard | Missing CLI clean blocker, no automatic install or secret transfer | PENDING |
| T046 | R13 | 029,036 | Operator CLI | status/resume/cancel/team/goal commands, JSON stderr/exit convention | Status nonmutating and ambiguous IDs error | PENDING |
| T047 | R13 | 031,046 | Mission runner | Ordered batch plan/dry-run/run/status/resume/rerun/mark, checks input fingerprint | No rerun completed task by accident; interruption safe | PENDING |
| T048 | R14 | 008,015 | Session observability | Local sanitized event correlation, usage/search/export/friction | Partial data unknown, export private by default, redaction tests | PENDING |
| T049 | R14 | 048 | Analytics | Timeline, turns, compare, regression thresholds, time coverage | Unpaired calls and missing durations reported; not billing totals | PENDING |
| T050 | R14 | 049,022 | Supervision | Diagnostic active run scan, bounded optional analysis, drafts | No unintended public issue or cross-project content leakage | PENDING |
| T051 | R13 | 046,049 | HUD | Read-only status, worker count/phase and stale state, presets | Does not mutate locks/tasks; Windows terminal tested | PENDING |
| T052 | R12 | 008,020 | Wiki and skill management | Local Markdown CRUD/search/lint, scope/ownership, no secrets in capture | Reserved name and untrusted content handling, deletion confirmation | PENDING |
| T053 | R15 | 010,048 | Notification gateway | Disable default; Discord Telegram Slack webhook/OpenClaw/Clawdbot/custom command opt-in, event dedupe | Mock retry, rate cap, secrets redacted, real delivery explicitly authorized | PENDING |
| T054 | R16 | 011,017 | Shell/code intel | Bounded argv inspection, optional summary, TS diagnostics global+files, CodeGraph opt-in | No raw eval/auto indexing, diagnostic errors distinguish failed invocation | PENDING |
| T055 | R16,R20 | 046,019 | Optional MCP/styles | Narrow local state/query tools, scope, schema and state version validation; output styles | MCP disabled default, malicious path/revision rejected; style not auth | PENDING |
| T056 | R18 | 018,034,043 | Legacy catalog | Deprecated/merged routes and migration docs, retired explore, visual-verdict etc | Every legacy surface named; no automatic execution | PENDING |
| T057 | R18 | 015,036 | Workstreams adapter | Feature gated unstable/REST supported methods, org check, explicit cloud/remote consent | Mock 403 and uncertain start reconciliation; live opt-in or experimental | PENDING |
| T058 | R17 | 030,036,051 | Windows native | PowerShell/Git Bash PATH, spaces, CRLF, junction, process tree, atomic rename | Real Windows CI and authorized live smoke or declared blocker | PENDING |
| T059 | R17 | 030,036 | Linux/macOS | CI actual OS, process cancellation/worktree/Unicode | Both matrix green; portability doc | PENDING |
| T060 | R20 | all core | Threat tests | Injection, tampered state, credentials, symlink escape, denial, budgets and data redaction | No critical findings; regression suite passes | PENDING |
| T061 | R19 | 018,021 | Packaging | Build dist, manifest/root, lock, third-party notices, tarball allowlist, marketplace fixture | Install from artifact on clean profile; no secrets/dev files | PENDING |
| T062 | R19 | 061,058,059 | Release pipeline | CI gates, checksums/provenance, version, changelog and rollback | Dry release only; actual publish requires owner approval | PENDING |
| T063 | R19 | 046,061 | Documentation | User install/upgrade/uninstall, examples, troubleshooting, settings schema and limitations | Examples tested with actual version or flagged proposal | PENDING |
| T064 | R19,R20 | 060,063 | E2E pilot | Small Next.js/Laravel or KMP fixture, actual authorized Droid run budget, interruption and clean uninstall | Build & tests, session IDs, reviewer evidence, no out-of-scope edits | PENDING |
| T065 | R19 | 064 | Final audit | All required skills/roles/operators, architecture, regression, release readiness | No unresolved P0/P1, no false green, explicitly labelled optional gaps | PENDING |
| T066 | R01–R20 | 065 | Parity baseline refresh | Compare upstream pinned catalog/current changes, map each row to evidence/test/exception | All baseline rows documented; owners approve equivalents; release decision explicit | PENDING |

## Task receipt template
- Task ID, owner/agent, run ID, plan revision, status
- Scope + file list, dependency evidence, model/effort/backend actually used
- Commands with exit status, source/diff hash, reviewer, artifacts
- Tests passed/failed/skipped and reason, blockers, known limitations
- Next action; never mark complete on model prose alone.

## M0 progress receipts

### T001 — VERIFIED
- Owner: leader. Session model: DeepSeek V4.1 Flash 1017. Live POC calls used `gpt-6.2-sol`.
- Baseline commit: `ab6cec072a79b898fcdfdb52cf1c04511b690bb3`.
- Evidence: `docs/evidence/T001/`, `compatibility.json`.
- Commands: `droid --version`, `droid --help`, `droid exec --help`, `droid plugin --help`, `droid plugin marketplace --help`, `droid plugin list`, `droid doctor --help`, `droid exec --list-tools`, `droid exec --list-tools --output-format json`, model probes for `gpt-6.2-sol`, `gpt-6.1-sol`, and an invalid id. All expected exits recorded in `docs/evidence/T001/commands.log`.
- SDK compile: `pnpm exec tsc --noEmit` in `spikes/sdk-probe` exit 0 with `@factory/droid-sdk` 0.12.0 and TypeScript 7.1.2.
- Model availability: `gpt-6.2-sol` is accepted by CLI validation and was used successfully in a live run; it is not printed in `droid exec --help`. Recorded, not silently substituted.
- Limitations: tool inventory is account-specific; only Windows exercised.

### T002 — VERIFIED
- Owner: leader.
- Evidence: `docs/evidence/T002/`.
- Local marketplace `omd-poc-marketplace` with plugin `omd-hello`; install/uninstall at project scope in a throwaway Git repository.
- Live execution: `droid exec --auto low --model gpt-6.2-sol --output-format json "/omd-hello"` exit 0, result `OMD_PLUGIN_POC_OK`, session `bd8a20c5-0875-49de-b1b2-a6e011bd816b`.
- Cleanup: plugin uninstalled, marketplace removed, plugin list and marketplace list match baseline. Temporary sandbox deleted.

### T003 — BLOCKED
- Compile probe passes; see `spikes/sdk-probe` and `docs/evidence/T001/sdk-probe.txt`.
- Live SDK session blocked: `AuthenticationError` because the SDK requires `FACTORY_API_KEY` and does not reuse the CLI login. `FACTORY_API_KEY` is not present in this environment; no credential was extracted.
- Consequence: exec backend is the proven path; SDK backend remains experimental until a key is supplied.
- Safe next action: provide `FACTORY_API_KEY` through the environment or an approved secret store, then run `node spikes/sdk-probe/run-probe.mjs`.
- Remaining after unblock: live session, streaming, interrupt, tool scoping, reasoning, unknown-model behavior.

### T004 — BLOCKED
- Evidence: `docs/evidence/T004/`.
- Captured on Windows 11: `SessionStart` (startup, resume, compact), `UserPromptSubmit`, `PreToolUse`, `PostToolUse` (Read), `Stop`, `PreCompact` (manual), `SessionEnd` (`other`, `prompt_input_exit`), and user cancellation (Esc produced no `Stop` and no relaunch).
- Blocked: real `SubagentStop` because the native `Task` tool is blocked by policy at low and medium autonomy; automatic `PreCompact` and `Notification` were not triggered; Linux/macOS plugin-root checks need those hosts.
- Limitation: the cancellation probe had no active OMD workflow, so workflow relaunch prevention still requires T019/T036 integration tests.
- Safe next action: run the same probe on Linux/macOS and when `Task` is policy-allowed; keep fixtures documented-only until then.

### T005 — VERIFIED
- Pinned `oh-my-codex` v0.28.5 at tag object `be0d79379fb8eef807d916304305e58dfc01bf45`, peeled commit `6861cc7278851997c0d58f3fd095b3b81e3480d2`.
- Catalog manifest at the tag: 33 skills, 30 agents; names match `docs/PARITY_MATRIX.md` with zero differences (`docs/evidence/T005/catalog-diff.txt`).
- Added `LICENSE`, `NOTICE`, `docs/evidence/T005/baseline-manifest.json`, and `license-inventory.md`; no upstream source vendored.
- Limitation: name-level parity only; behavioral parity remains open.

### T006 — VERIFIED
- Evidence: `docs/evidence/T006/`.
- Fresh copy without `node_modules`, `dist`, `.git`, or `docs`: frozen install, format check, lint, typecheck, test, build, and plugin verification all exit 0.
- Toolchain: Node v24.19.0, pnpm 11.24.0, TypeScript 5.9.3, ESLint 10.17.0, Vitest 5.1.2.
- TypeScript pinned to 5.9.3 because typescript-eslint 8.77.0 peers on `<6.1.0`; the T001 SDK probe used 7.1.2.
- Added workspace packages `@omd/core`, `@omd/droid-adapter`, `@omd/cli`, `@omd/mcp`, CI matrix, contract test, POC layout test, and `verify:plugin`.
- Not yet proven: the CI workflow has not run on GitHub; only local Windows execution is recorded.

### M0 gate — NOT PASSED IN FULL
- T003 is blocked on a live SDK credential; the SDK does not reuse `droid login`. See `docs/evidence/T003/`.
- T004 captured `PreCompact` manual, `SessionEnd`, and cancellation, but real `SubagentStop` is blocked by Task policy and Linux/macOS checks need those hosts. See `docs/evidence/T004/`.
- The exec backend is proven; the SDK backend remains experimental. T006 and schema-only work may proceed because they depend on T001/T005.
- No M0 completion is claimed. `docs/evidence/M0/STATUS.md` records the exact blocker and safe next action.

## M1 progress receipts

### T007 — VERIFIED
- Evidence: `docs/evidence/T007/`; owner leader, delegated to a worker subagent on the inherited model.
- Added strict Zod schemas for primitives, run, task, event (14-member discriminated union), evidence, plan, agent, config, and a v0-to-v1 event migration.
- Config schema now parses `examples/omd.settings.example.json` directly; `DEFAULT_CONFIG` is locked to it by a drift test.
- Timestamps reject impossible calendar dates; task graphs reject self-dependency, unknown dependencies and cycles; plan receipts reject revision or digest mismatch.
- Gates: format, lint, typecheck, test (16 files / 209 tests), build and test-source typecheck all exit 0.
- Limitation: no transition-legality or cross-document invariant enforcement yet; those belong to T008 onward.

### T008 — VERIFIED
- Evidence: `docs/evidence/T008/`; owner leader, delegated to a worker subagent on the inherited model.
- Added `EventJournal` (canonical append, fsync, contiguous revisions, SHA-256 `prevHash` chain, duplicate-id and foreign-run rejection, in-process serialization), `SnapshotStore` (atomic temp/fsync/rename, strict read expectations), deterministic projection, canonical JSON, injectable `JournalFs` and `NodeJournalFs`, and typed journal errors.
- Corrupt final tails are quarantined with fsync before repair; invalid middle lines, duplicate ids, chain breaks and mixed run ids leave the file unchanged.
- Gates: format, lint, typecheck, test (24 files / 316 tests), build and state tests (5 files / 52 tests) all exit 0.
- Limitation: cross-process exclusion is T009; same-size external rewrites are not detected by the size witness.

### T010 — VERIFIED
- Evidence: `docs/evidence/T010/`; owner leader.
- Added a pure policy layer: cancellation precedence, run/task deadlines, per-run budget overrides with settings caps, worker/turn/attempt limits, agent tool allowlists, read-only-role write denial, typed denials, budget snapshots with cost explicitly unknown, and failure classification that never retries permission or organization denials and reconciles unknown outcomes.
- Gates: format, lint, typecheck, test (24 files / 316 tests), build and policy tests (23 tests) all exit 0.
- Limitation: cost/token totals remain unknown; no billing total is inferred.

### T012 — VERIFIED
- Evidence: `docs/evidence/T012/`; owner leader.
- Added layer merge with `explicit > project > user > defaults` precedence, strict final validation, unsafe-key rejection and caller-layer immutability.
- Added model catalog validation and routing through explicit, role and tier references; exact ids must exist and requested efforts must be advertised. Unsupported ids/efforts are typed blockers unless `allowFallback` is explicitly enabled; `inherit` remains host-owned. Resolved routing config excludes state paths and unrelated sections.
- Gates: format, lint, typecheck, test (24 files / 316 tests), build and config+routing tests (32 tests) all exit 0.
- Limitation: the catalog is injected; no live SDK `listModels` adapter is wired yet (T015).

### T009 — VERIFIED
- Evidence: `docs/evidence/T009/`; owner leader, initial implementation delegated to a worker subagent, then reviewed and hardened in the main tree.
- Added a run lock with owner UUID, PID/host/start identity, heartbeat expiry and positive fencing token; live, foreign-host and unverified owners are refused, while an expired dead owner or a provably reused PID permits takeover.
- A short-lived exclusive guard serialises takeover, renew and release. Review found and fixed a double-steal race in the worker version; the guard plus atomic replacement replaces the unsafe archive flow.
- Real Windows testing exposed transient `EPERM` on replace while readers were active; replacement retries with bounded backoff under the guard.
- Corrupt locks and guards fail closed and remain byte-identical; release verifies owner, token and acquisition instant before unlinking.
- Task leases reject missing/expired/foreign/stale claims; `nextTaskLease` raises the token above the prior claim and attempt count.
- Gates: format, lint, typecheck, test (31 files / 405 tests), build and state tests (8 files / 82 tests) all exit 0; real-filesystem concurrency test passed 20 consecutive runs.
- Limitation: a clean release starts a new token chain; Node's portable probe cannot read process start instants, so PID reuse with a live null-start owner fails closed. Only Windows executed.

### T013 — VERIFIED
- Evidence: `docs/evidence/T013/`; owner leader.
- Added an evidence registry that validates declared artifacts by realpath containment, SHA-256 and size before writing an immutable, canonical record with a body digest.
- Reading revalidates the digest; on-disk or in-memory tampering is rejected. Missing, malformed and path-traversing evidence ids are rejected before filesystem access.
- Reviewer receipts bind the record digest and journal source; reviewer identity and session must differ from both the validator and author, and approval requires a passing record. `assertReceiptBinding` rejects stale sources and mismatched receipts.
- `NodeEvidenceFs` uses exclusive create, fsyncs before success, preserves existing records on `EEXIST`, and removes only a partial file created by the same failed write.
- Gates: format, lint, typecheck, test (28 files / 375 tests), build and evidence tests (16 tests) all exit 0.
- Limitation: only Windows executed; artifact bytes are not copied into the record, so consumers must rehash before reuse.

### T014 — VERIFIED
- Evidence: `docs/evidence/T014/`; owner leader.
- Added framework-free engine, state, validator, Git, notification and clock ports with Zod boundaries and one typed `PortError`. The engine port normalizes events, reports capabilities and exposes start, resume, stream and interrupt.
- Added deterministic `ManualClock`, `FakeEngine`, `FakeState`, `FakeValidator`, `FakeGit` and `FakeNotifier` doubles, exported through `@omd/core/testing`. Fake entry points defer validation so failures surface as rejected promises.
- Added a dependency-graph contract test that rejects core-to-SDK/adapter imports, relative escapes, self-imports and `child_process` outside the reviewed platform runner.
- Gates: format, lint, typecheck, test (33 files / 416 tests), build and port/dependency-graph tests (11 tests) all exit 0.
- Limitation: the fakes prove contracts only; SDK and exec adapters are T015/T016, and live SDK smoke remains blocked by T003.

### T011 — VERIFIED
- Evidence: `docs/evidence/T011/`; owner leader, delegated to a worker subagent in an isolated worktree, then reviewed and integrated.
- Added absolute-path classification, lexical containment with Windows drive/case and sibling-prefix defense, realpath containment against symlink/junction escapes, atomic temp/fsync/rename writes, and argv-only process execution with allowlisted env, byte caps, timeout/abort and tracked-child termination.
- Gates: format, lint, typecheck, test (27 files / 359 tests), build and platform tests (3 files / 43 tests) all exit 0.
- Limitation: only Windows executed; POSIX direct-child kill is implemented but waits for the T059 matrix. Runner-level `cancelAll` is deferred to T014/T036.

### M1 exit gate — VERIFIED
- Evidence: `docs/evidence/M1/`; tasks T006–T014 are VERIFIED.
- Added `fast-check` 5.0.1 property coverage for canonical JSON key-order/digest invariance and accepted dependency chains with rejected back edges, plus the existing crash-recovery and lock-fencing suites.
- Gates: format, lint, typecheck, test (34 files / 418 tests), build and the property suite (2 tests, 300 seeded runs) all exit 0.
- Carried blockers: M0 remains incomplete because T003 needs `FACTORY_API_KEY` and T004 needs an allowed Task policy plus Linux/macOS hosts. No live SDK compatibility is claimed.

## M2 progress receipts

### T016 — VERIFIED
- Evidence: `docs/evidence/T016/`; owner leader.
- Added the reviewed platform `startLineProcess` transport, safe one-shot argv construction, JSON result parsing, JSON-RPC envelope parsing, `RpcChannel` and `DroidExecEngine implements EnginePort`.
- The engine never emits `--skip-permissions-unsafe`, defaults permission requests to `cancel`, rejects flag-like values, confines prompt references to the agent cwd, and sends explicit `off` autonomy instead of letting the host escalate.
- Turn results fail closed: protocol errors, early process exit and timeouts produce an error plus an `unknown` result; only a completed turn is `pass`; interruption is `fail`.
- Tests use a real child Node process speaking newline-delimited JSON-RPC, covering negotiation, settings, permission cancellation, malformed input, early exit, interruption, resume and request timeout.
- Gates: format, lint, typecheck, test (38 files / 447 tests), build and the targeted adapter/line-process suite (5 files / 30 tests) all exit 0.
- Limitation: the fixture proves framing and process handling, not a live Droid run. SDK-versus-exec parity is at the shared port/event contract until T015 exists; live SDK smoke stays blocked by T003. Only Windows executed.

### T017 — VERIFIED
- Evidence: `docs/evidence/T017/`; owner leader.
- Added the canonical role catalog: 18 generated active/internal droids, all 30 OMX role records including merged/deprecated mappings, and an eager parity check that rejects missing, duplicate or mismatched targets.
- Added constrained droid Markdown rendering and parsing. The model defaults to `inherit`; an explicit model is accepted only after discovery-catalog validation, and an effort is emitted only when that model advertises it.
- Read-only droids can never receive `Edit`, `Write`, `Execute`, `Bash` or `Task`; the runtime policy list now covers the added read-only roles (`analyst`, `code-reviewer`, `vision`).
- Gates: format, lint, typecheck, test (39 files / 455 tests), build and the role suite (8 tests) all exit 0.
- Limitation: T017 produces the catalog and renderer; writing the files into the plugin bundle and install contract belongs to T018. Only Windows executed.

### T018 — VERIFIED
- Evidence: `docs/evidence/T018/`; owner leader.
- Added the pure bundle generator and generated `plugins/oh-my-droid`: manifest, role-guide skill, `/omd-roles` command, 18 droids, nine hook registrations, output style, empty MCP config and a dependency-free `.mjs` metadata runtime.
- Path schema rejects traversal and case-insensitive collisions; hook arguments use `${DROID_PLUGIN_ROOT}` and never contain an unsafe bypass.
- `pnpm build` regenerates the bundle; `pnpm check:plugin` detects drift and stale files in CI. No TypeScript runtime is shipped.
- Live packaged smoke: installed from a temporary local marketplace, `/omd-roles` returned all 18 roles (Droid session `4a352919-2c4a-48fc-ab7e-7bc6196e4aca`), then plugin and marketplace were removed.
- Gates: format, lint, typecheck, test (41 files / 467 tests), build, bundle check and manifest verification all exit 0.
- Limitation: the hook entry point was a safe placeholder at T018; T019 replaced it with the bounded bridge. Only the role-guide command/skill is implemented. Only Windows executed.

### T015 — BLOCKED (live credential), mock contract complete
- Evidence: `docs/evidence/T015/`; owner leader.
- Added `DroidSdkEngine` over the public SDK 0.12.0 `createSession`, `resumeSession`, `stream`, `updateSettings`, `interrupt`, `close`, `waitForBackgroundWork` and `listModels` surfaces, with a narrow injectable facade and lazy production loader.
- Create options carry explicit cwd, model/effort/autonomy, allow-only `restrictToolIds` and an abort signal. Permission prompts always cancel; AskUser returns a validated cancellation.
- Stream mapping covers assistant, tool call/result, usage, error and terminal result. Malformed known events produce `sdk-protocol` plus an `unknown` result. A passing result is withheld until background work settles; abort, timeout, idle interrupt and close are bounded.
- Extracted the prompt-file realpath/one-MiB boundary into a shared adapter helper; exec tests still pass.
- Gates: format, lint, typecheck, test (43 files / 483 tests), including 16 new SDK adapter tests, all exit 0. The adapter compiles against the installed SDK types.
- Live smoke is BLOCKED by T003: `FACTORY_API_KEY` is absent and the SDK does not reuse the CLI login (`AuthenticationError`). No credential was searched for or extracted. Safe next action: provide a scoped key and run a bounded read-only SDK session.
- Limitation: mock tests establish the contract only, not live compatibility; resumed sessions retain their creation-time tool list. Only Windows executed.

### T020 — VERIFIED
- Evidence: `docs/evidence/T020/`; owner leader.
- Added `planSetup`/`applySetup` for project and user scope, with `.omd/install.json` ownership, persisted merge policy and exact-content AGENTS.md backups.
- Managed blocks are replaced only when the recorded digest matches. Edited, duplicate, unbalanced or unverifiable markers stop before any write; existing AGENTS text, line endings and valid settings are preserved.
- Settings are strict-parsed before use and created from documented defaults only when absent. Invalid settings/manifests, directory/symlink targets and concurrent changes fail closed. Writes use atomic temp/fsync/rename with canonical parent containment checks.
- Idempotence verified: a second plan is `changed: false`, apply creates no backup and leaves files byte-identical. User scope writes only `~/.factory/AGENTS.md` and `~/.omd/`.
- Gates: format, lint, typecheck, test (44 files / 497 tests), build, bundle check and manifest verification all exit 0.
- Limitation: core API only; `/omd-setup` CLI wiring and cross-process locking remain later work. No live Droid instruction-discovery smoke was run. Only Windows executed.

### T021 — VERIFIED
- Evidence: `docs/evidence/T021/`; owner leader.
- Added `planUpdate`/`applyUpdate` with expected-version checks, semver downgrade refusal unless explicitly allowed, ownership-manifest preflight and setup-plan reuse. A missing or malformed manifest refuses update instead of guessing ownership.
- Added `planUninstall`/`applyUninstall`: remove only the digest-owned AGENTS block, remove a settings file only when setup created it and it is pristine, then remove the manifest. Modified or user-owned settings, unmanaged AGENTS and backups are preserved.
- The manifest records block insertion layout so uninstall restores the original AGENTS bytes exactly; an AGENTS file created by setup is removed when only its block remains.
- Update/uninstall transactions persist exact file snapshots and phase metadata under `.omd/backups/`. In-process failures restore only files matching the planned write; concurrent unowned edits produce `rollback-conflict` and are left untouched.
- Tests cover upgrade, reinstall, missing manifest, version mismatch, downgrade refusal/allow, simulated manifest-write failure with byte restoration, concurrent-edit rollback conflict, exact uninstall restoration, pristine and modified settings, unmanaged files and repeated uninstall.
- Gates: format, lint, typecheck, test (45 files / 505 tests), build, bundle check and manifest verification all exit 0.
- Limitation: core API only; command wiring and cross-process locking remain later work. A crash-orphaned `prepared` transaction requires manual snapshot review; it is not replayed automatically. Only Windows executed.

### T022 — VERIFIED
- Evidence: `docs/evidence/T022/`; owner leader.
- Added a pure `runDoctor` report over strict probe input with nine checks: CLI, engine, auth, models, worktree, hooks, plugin scope, settings and optional state.
- Readiness is split into `installedReady` (static checks, auth excluded), `runtimeReady` (static pass plus a passing live auth smoke) and the documented `productionReady` release field, so a static-only report cannot claim live runtime readiness.
- A live auth smoke is optional; skipped on request is a warning, failed is `not-ready`, and skip mode always reports `skipped`. Missing explicit models, malformed or short hook registrations, invalid settings, an unwritable state root and plugin scope mismatches are all diagnosed with exact issue text.
- Static tests cover simulated auth failure staying `not-ready`, scope mismatch, model `inherit` versus an undiscovered explicit model, hook count/malformed events, omitted state, unknown input fields and an invalid clock.
- Real probes on Windows 11: `droid` 1.41.0, all nine packaged hook events, model probe exit 0, SDK 0.12.0 types compile; the OMD plugin is not installed in the repository, so the recorded real report is honestly `not-ready` on `plugin-scope`. No live auth or model request was made.
- Gates: format, lint, typecheck, test (46 files / 516 tests), build, bundle check and manifest verification all exit 0.
- Limitation: core evaluator only; `/omd-doctor` CLI wiring and probe collection remain later work. Live SDK auth stays blocked by T003 (`FACTORY_API_KEY`). Only Windows executed.

### T019 — VERIFIED
- Evidence: `docs/evidence/T019/`; owner leader.
- Added strict schemas for all nine documented hook events with a 1 MiB cap, fatal UTF-8 decoding and diagnostics limited to field paths/issue codes. `runHook` is a pure bridge with injected clock, bindings and atomic event ledger.
- Continuation requires an exact owned session, a continuable active run, remaining tasks, an unused attempt and an expired cooldown. Foreign sessions, terminal/cancelled runs, empty work, `stop_hook_active` re-entry, replay and concurrent delivery are no-ops.
- State is bound at `.omd/hooks/sessions/<sha256(session_id)>.json`; the generated dependency-free `hooks/omd-hook.mjs` revalidates it, claims the event with exclusive creation, increments attempts under a lock with atomic fsync/rename, and emits only a documented Stop block decision. All failure paths swallow to no-op.
- Live packaged smoke: installed the generated bundle from a temporary marketplace, seeded one active binding for Droid session `dc686c77-d2c6-493e-821f-8c7c5c30d346`, resumed it and observed one real Stop continuation (`attempts: 1`, `maxAttempts: 1`, claim `.seen/f8ed0bde…`). Plugin and marketplace were removed afterward.
- Concurrent runtime test spawns two real Node hook processes; exactly one continues and persists one attempt. Malformed state remains byte-identical.
- Gates: format, lint, typecheck, test (48 files / 537 tests), build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Limitation: live `SubagentStop`/`Notification` payloads remain uncaptured because T004 is blocked; the runtime uses the same exact-session Stop path for SubagentStop but no live SubagentStop is claimed. The workflow runtime does not yet write bindings in normal operation, so the live probe seeded the documented state. User stop relies on the observed T004 behavior that Esc emits no Stop, plus the cancelled-state refusal; an active-workflow Esc rerun belongs to T036. Only Windows executed.

### T023 — VERIFIED
- Evidence: `docs/evidence/T023/`; owner leader.
- Added the pure Deep Interview engine and Node store. Profiles are quick 5/0.30, standard 12/0.20 and deep 20/0.15; every session records weights, threshold and `omd-ambiguity-v1`.
- Normalized clarity covers intent, scope, constraints, acceptance and dependencies. Score is the weighted clarity gap, and all five dimensions must be covered before a below-threshold score becomes ready. Answers are one parent question at a time; every mutation rejects a foreign parent session.
- Regular answers cannot lower clarity. The single assumption revisit may lower the earlier estimate, carries `revisitOf` and is refused a second time. The cap becomes a persisted `ambiguity-cap` blocker; narrow keeps it blocked, explicit assumptions move it to ready while preserving high ambiguity.
- State persists at `.omd/interviews/<uuid>/session.json` and the spec at `spec.md`. Loading revalidates the score and parent, rejects tampered state, and the store rejects symlink/junction redirection. Finalization records spec digest/size and writes the spec before complete state.
- Spec rendering includes brief, repository facts, Q/A, clarity table, acceptance criteria, non-goals, assumptions, cap decision, decision log and the optional autoresearch evaluator/artifact contract.
- A sentinel source file stayed byte-identical; only `session.json` and `spec.md` were created. Deterministic parent-flow and cap fixtures are recorded in the evidence.
- Gates: format, lint, typecheck, test (49 files / 548 tests), build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Limitation: core API only; `/omd-deep-interview` and `omd` CLI wiring belong to T046. Clarity updates are caller-supplied heuristics, not NLP or calibrated probability. Autoresearch records a contract only; T026/T043 create and verify research. Only Windows executed.

### T024 — VERIFIED
- Evidence: `docs/evidence/T024/`; owner leader.
- Added the pure planning engine, deterministic Markdown renderer and Node plan store. A draft requires affected paths, dependency order, acceptance criteria with verification and evidence kind, failure/rollback, at least one risk with mitigation, complexity, non-goals and assumptions.
- Direct plans have no interview source; interview plans require a complete source; review plans set `reviewRequired` and may start from either a direct draft or a frozen interview. Every duplicate path, dependency or criterion and every criterion whose verification merely copies it is rejected.
- Plan identity is revision 0 and `draft`. The record stores the SHA-256 of the exact Markdown bytes; the digest is not embedded, so it is not self-referential. Loading rechecks the id, path, schema and Markdown digest.
- Sourced plans must resolve to a complete interview whose spec path and digest match; the store re-hashes the spec bytes before writing. `.omd` and plan directories are checked per segment with `lstat` and real-path containment, so junction redirection cannot receive a write.
- The Markdown is written before the record. A sentinel source file stayed byte-identical; only `.omd/plans/<planId>/plan.json` and `plan.md` were created. Deterministic review-plan evidence is recorded with its rendered hash.
- Gates: format, lint, typecheck, test (50 files / 555 tests), build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Limitation: core API only; `/omd-plan` and `omd plan` wiring belong to T046. A review plan records the requirement but not a receipt; independent review, revisions and stale-receipt rejection are T025. Testability is structural, not semantic. `runId` is required until T029 supplies run creation. Only Windows executed.

### T025 — VERIFIED
- Evidence: `docs/evidence/T025/`; owner leader.
- Added the pure Ralplan engine, strict receipt/session schemas, iteration paths and Node store. `createRalplan`, `recordRalplanReview` and `reviseRalplan` enforce interactive, advisory and deliberate modes.
- Architect follows the planner draft, critic follows architect approval, and interactive mode adds user draft and final gates. Planner, architect and critic identities must be distinct; user gates reject any configured reviewer identity. Every receipt binds plan id, revision, exact Markdown digest, iteration, role, reviewer and author, and carries its own canonical-body hash.
- A critic rejection leaves `revision-required`; revision advances the same plan by one and makes prior receipts stale. Reject at the iteration cap becomes `blocked` with `iteration-cap`; blocked verdicts stop at the reporting role. Advisory approval ends `planned` with no handoff; interactive approval ends `approved` with a handoff carrying the receipt ids, still only lifecycle evidence rather than permission.
- Iterations persist immutable snapshots under `.omd/plans/<planId>/ralplan/iterations/NNN/`; the root plan advances only on revision. Loading rechecks session semantics, root-plan freshness, every snapshot record and Markdown digest, every receipt hash and real-path containment. Tampered receipts, changed snapshots, a removed interactive draft approval, a changed root plan and a `ralplan` junction all fail closed.
- Evidence records an advisory flow (`architect-review -> critic-review -> revision-required -> architect-review -> planned`), a post-revision stale-receipt rejection, an interactive approved handoff, exact plan hashes, the final critic receipt and a byte-identical source sentinel.
- Gates: format, lint, typecheck, test (51 files / 566 tests; 11 Ralplan tests), build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Limitation: core API only; `/omd-ralplan`, model-driven turns and CLI wiring belong to T046, and T028 owns end-to-end plan-card review. There is no cross-process lock around `recordReview`, and a crash can leave an orphan receipt or partial revision that `load` rejects rather than repairs. Handoff is not an execution permission. Plan quality remains structural plus reviewer findings. Only Windows executed.

### T026 — VERIFIED
- Evidence: `docs/evidence/T026/`; owner leader.
- Added the pure best-practice research engine, strict source/finding/artifact schemas, escaped deterministic renderer, UUID paths and immutable Node store. A record requires at least one official, upstream, release-note, standard or maintainer source; third-party summaries are supplemental only.
- Every citation must resolve, every finding and the recommendation must cite a primary source, every supplied source must be cited, and duplicate source ids, URLs, finding ids and citations are rejected. Source records carry publisher, optional version/publication date, access date and a caller-supplied content digest.
- Freshness is computed from source publication dates and a bounded max age; stale and undated sources are recorded and rendered. The artifact requires at least one limitation and records the handoff target `plan` or `ralplan`, with `executionAuthorized: false` and a hash binding the exact Markdown.
- Source titles, versions, excerpts, findings and repository context are escaped as untrusted data. `<script>` and instruction-like text stay evidence; an `instructions` field is rejected; no URL is fetched and no source text sets a control field.
- State persists at `.omd/research/<researchId>/research.json` and `research.md`. Saving the same id raises `record-exists`; loading checks the record schema, research id, Markdown hash and a fresh render. Missing project roots are not created, `research` junctions are rejected, and a sentinel source stayed byte-identical.
- Gates: format, lint, typecheck, test (52 files / 575 tests; 9 research tests), build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Limitation: core API only; `/omd-best-practice-research`, model-driven gathering and CLI wiring belong to T046, and T028 owns plan-card consumption. No URL fetch or snapshot store is implemented; `contentSha256` is a caller assertion, official/supplemental classification is not independently verified, and freshness is age-based rather than semantic conflict detection. Only Windows executed.

### T027 — VERIFIED
- Evidence: `docs/evidence/T027/`; owner leader.
- Added the pure analysis report engine, strict ranked finding schemas, escaped renderer, UUID paths and read-only Node store. Findings are numbered contiguously and labelled `evidence`, `inference` or `unknown`, each with a confidence.
- Evidence records cite repository-relative paths and line ranges with an excerpt. Evidence findings require cited evidence and no inference basis; inference findings require both; missing, unused, duplicate or unresolved evidence is rejected. Unknown findings and top-level unknowns carry the unresolved question and an optional next probe.
- The store resolves every cited path under the real project root, rejects symlinks, non-files and files over 4 MiB, and verifies the excerpt equals the exact source lines. Saving writes only `.omd/analysis/<analysisId>/analysis.json` and `report.md`; loading re-verifies the source lines and invalidates a report after a cited line changes.
- The report binds its exact Markdown hash and a fresh render, so a changed record statement or Markdown is rejected. A scope or evidence path traversal, a source symlink and an `.omd/analysis` junction all fail closed; a missing project root is not created.
- A sentinel source stayed byte-identical and the source file was not edited. The evidence records three ranked labels, the cited `src/divide.ts:1-3` excerpt, source-drift invalidation, wrong-excerpt rejection, inference-basis rejection and path-traversal rejection.
- Gates: format, lint, typecheck, test (53 files / 583 tests; 8 analysis tests), build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Limitation: core API only; `/omd-analyze`, model-driven exploration and CLI wiring belong to T046. The caller supplies evidence and findings; the store verifies cited lines but not a whole-file digest or semantic causality. Causal status is not modelled. Only Windows executed.

### T028 — VERIFIED
- Evidence: `docs/evidence/T028/`; owner leader.
- Added the planning conformance card engine, strict card/authorization schemas, escaped renderer, optional plan-card store and the read-only `omd plan card` command. The card composes the plan identity and digest, scope, testable criteria, risks, current Ralplan receipts, optional research evidence, branch policy and gate blockers.
- A review-mode plan without a Ralplan session is `missing`; an incomplete session is `pending`; blocked, revision-required and advisory sessions keep the gate closed. Approved cards require architect and critic approvals; interactive cards additionally require user-draft and user-final approvals. `authorizePlanExecution` rejects a closed gate with `approval-missing`.
- The branch policy requires an `omd/` branch distinct from the base and protected branches, a worktree and no push. It is declarative and does not create a branch or worktree; T030 owns that boundary.
- Research is attached as evidence with stale/undated warnings and a `ralplan`/`plan` target check. It never changes the approval gate. A plan/session mismatch and a tampered card are rejected.
- `NodePlanStore.loadDocument` now re-verifies a bound interview spec on reload; a changed spec invalidates the plan. The source sentinel stayed byte-identical and the evidence records `sourceEdits=none`.
- The CLI tests cover blocked JSON, `--require-approved` exit 3, approved JSON, unsafe branch exit 2, malformed input and help. The core conformance suite covers approved, interactive, missing, pending, advisory, research, branch and tamper cases.
- Gates: format, lint, typecheck, test (55 files / 596 tests; 9 conformance and 3 CLI tests), build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Limitation: branch policy is declarative; no Git discovery, branch creation or worktree exists until T030. The card is local lifecycle evidence, not host permission. `omd plan card` is a narrow read-only slice; wider CLI remains T046. No interactive question UI is added. Only Windows executed.

### T029 — VERIFIED
- Evidence: `docs/evidence/T029/`; owner leader.
- Added the core goal manager in `packages/core/src/goal/`: strict goal/revision/ledger schemas, plan-card-bound creation, DAG import and cycle/scope checks, legal task transitions, append-only add/reorder/revise/annotate/supersede/split steering, evidence-bound checkpoints and a strict completion record.
- Goals live under `.omd/goals/<goalId>/` with an exclusive `goal.json`, a hash-chained `ledger.jsonl` and one immutable `revisions/NNNNNN/goal.json` snapshot per mutation. Loading rejects tampered snapshots, a broken chain, non-contiguous revisions and a rolled-back head.
- Completion requires every non-superseded task completed with fresh pass evidence, the same approved plan card, four distinct goal-scoped records in cleanup → post-clean → final → review order, independent code-review and architecture-review approvals, and a proved invariant entry for each requirement. Failed gates write no revision.
- Evidence scenario: create at revision 1, resume at revision 3 with `g002-cli` ready, reject a stale-source checkpoint without writing, add and supersede a steering task at revisions 6–7, then complete at revision 8 with two completed tasks and one superseded task. A cyclic DAG and an unapproved card are both `invalid-input`; the source sentinel stayed unchanged.
- Tests: goal suite 20 cases covering DAG rejection, stale/wrong-task/failed evidence, attempts, partial resume, all steering kinds, strict completion, superseded dependencies, invariant evidence distinctness, clock rollback and tamper/rollback. Full gates: format, lint, typecheck, test (56 files / 616 tests), build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Independent review found and we fixed: atomic temp files no longer poison the allowed directory set; a missing or stale root projection that matches a verified revision is repaired on load; a backward clock is rejected before it poisons the ledger; steering cannot add or split a task that depends on superseded work; invariant implementation/test/review evidence must be distinct; caller limit violations are reported as input errors rather than corruption. The root is never accepted as authority over the ledger.
- Limitation: core API only; typed `omd ultragoal` CLI/MCP and caller identity belong to T046, scheduler/worker integration to T031/T034. The creation caller supplies an immutable evidence source revision, so all goal evidence must use that source; an advancing run journal needs a future rebind. Local state is lifecycle evidence, not a permission or a cross-process lock; concurrent writers are guarded by exclusive creation and stale-revision checks, not a lock service. A crash between revision snapshot and ledger still fails closed; reconciliation remains T036. No live model turn, worktree or source edit is exercised. Only Windows was run.

### T030 — VERIFIED
- Evidence: `docs/evidence/T030/`; owner leader.
- Added `packages/core/src/worktrees/` and `packages/core/src/platform/git.ts`. A worktree record binds the repository root, common directory, controlled checkout, generated `omd/` branch, pinned base, head and task write paths.
- Creation discovers the repository, rejects a bare repository or an explicit base other than the current `HEAD`, and refuses a dirty base checkout. It walks the controlled root with `lstat` and real-path containment before creating an exclusive `creating` record, then verifies the Git-returned path, branch, base and head before atomically writing `ready`. It never stashes, resets or checks out the caller's work.
- Scope checks cover current status and committed diffs. A supplied result commit must equal the worktree `HEAD` (`stale-result`); committed and uncommitted files are unioned before checking. Every changed repository-relative path is checked against the recorded write paths; matching is separator-normalized and case-folded on Windows. A violation throws without modifying the worktree. The real fixture proves an out-of-scope change is rejected and an in-scope commit passes and reports its exact path. Diff digests hash the raw binary patch bytes from a private temp file.
- Cleanup is per owned record. Non-forced removal refuses a dirty worktree; explicit force removes only the checkout and retains the branch ref for inspection. The adapter refuses to remove the main working tree. No stash command exists anywhere in the boundary.
- The real Git fixture observes `dirtyBase=dirty-base`, `dirtyBaseHeadUnchanged=true`, `dirtyBaseStashEntries=0`, `basePinned=true`, `scopeViolation=scope-violation`, `diffScope=src/app.ts`, `dirtyCleanup=dirty-worktree`, `forcedCleanup=removed`, `mainWorktreeRemove=invalid-input`, `branchConflict=git-conflict`, `junctionRoot=path-escape` and one remaining worktree. It deliberately does not ignore `.omd/`: the base-status check filters OMD-owned paths, and the test creates a second worktree while the first record exists. The flow was reproduced twice with SHA-256 `afb725239e082862e31a2a04b33edd5d024b6a9a71efae6b12ccf06e8c4fa9e8`.
- Tests: opt-in real Git run 21 targeted cases (7 manager, 5 real Git, 9 ports); default suite 57 files passed, 1 skipped; 623 tests passed, 5 skipped. Real Git tests require `OMD_TEST_GIT=1` so the default suite does not create worktrees. Full gates: format, lint, typecheck, test, build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Limitation: core API only; scheduler leases, worker assignment and evidence upload belong to T031/T032/T033. A dirty base is rejected, not snapshotted. A crash after Git creates a checkout but before the `ready` record remains inspectable but fails closed; reconciliation belongs to T036. Scope is Git-visible, so ignored files are not observed. Forced cleanup removes the checkout but not its branch, and no branch deletion is implemented. The controlled-root walk has local TOCTOU limits between `lstat` and later commands, though both ends reject symlink/junction escape. Only Windows was run.

### T031 — VERIFIED
- Evidence: `docs/evidence/T031/`; owner leader.
- Added `packages/core/src/scheduler/`: strict option/snapshot schemas, a typed error, and the `Scheduler` state machine for one run. The constructor rejects mixed runs, duplicate ids, unknown dependencies, cycles, a `ready` or active task with incomplete dependencies, inconsistent leases and invalid stored attempts.
- Readiness is reconciled at a monotonic logical instant. Expired leases are reclaimed, an expired running lease records a timeout failure and retries or terminalizes through the policy classifier, failed/blocked/cancelled/superseded dependencies cascade to `blocked`, and pending work becomes `ready` only when every dependency is `completed`.
- Claim order is descending priority then ascending id, using the same locale-independent comparator as goal ready ordering. Claims respect the concurrency cap and skip a candidate whose declared write paths overlap an active task, segment-aware and case-folded on win32. Start consumes one attempt; heartbeat/start mint a token above both the task entry and a run-level high-water; the highest token per task survives release, expiry and restore, and tokens are unique across tasks in the run.
- Retryable failures return the task to `pending` after `baseMs * 2^(attempt-1)` capped by `maxMs`. Cancellation, permission, organization policy, unknown and irreversible outcomes are terminal. Once the global attempt budget is spent, reconciliation blocks every remaining pending/ready task rather than leaving a ready queue that can never be claimed.
- `exportState`/`restore` round-trip tasks, retry times, latest failure records, every fencing entry, the fencing high-water and the last logical instant. Restore rejects a foreign run, unknown/duplicate references, a missing or out-of-range token, a high-water below a task token, a retry on a non-pending task, a future failure and an impossible state. A backward host clock clamps to persisted updates instead of poisoning every later call.
- Deterministic fixture `docs/evidence/T031/flow.txt` observes `order=t-extra,t-a-high,t-b-high`, `remainingReady=t-low`, `capFourthClaim=null`, `claimFencingTokens=2,3,4`, `pathConflictSkipped=t-b`, `win32CaseFoldBlocked=true`, `linuxKeepsCaseDistinct=true`, `retryDelayMs=1000`, `retryDelayClampedMs=1500`, `blockedCascade=t-child,t-grandchild`, `attemptBudget=budget-exhausted,t-b:blocked`, `budgetReadyBlocked=blocked`, `expiredLease=t-a`, `fencingTokens=3:4`, `staleLease=lease-invalid:fencing-token`, `restoredRunning=running`, `heartbeatFencingToken=4>3`, `clockRollbackClamped=true`, `futureUpdateClamped=true`, `tamper=state-invalid`, and eight random DAG seeds completing all 12 tasks. It was reproduced twice with SHA-256 `98d538b4d2483c89ddfb7e4ee8c3aff065e7b90e1ee0bff1f82ea720ebe3bbff`.
- Tests: scheduler suite 26 cases covering validation, priority/id order, dependencies, cap and write conflicts, the win32 fold, lease renewal/expiry/fencing, token high-water rollback, dropped fencing history, retry growth and clamp, terminal classes, irreversible work, global budget and leftover ready work, release, snapshot round-trip and tamper, logical clock clamping and an eight-seed random DAG property that holds multiple concurrent leases. Full gates: format, lint, typecheck, test (58 files passed / 1 skipped; 649 tests passed / 5 skipped), build (28 plugin files, no drift), bundle check and manifest verification all exit 0.
- Independent review found and we fixed: stored `ready` or active work could start with incomplete dependencies; a future `lastNow` permanently rejected later clock reads; retry entries outlived a terminal/blocked transition and made the scheduler's own snapshot unloadable; a spent global budget left permanently unclaimable ready work; a dropped or rolled-back per-task fencing entry could reissue a live token; failure vocabulary was duplicated; snapshots used a literal schema version and ad-hoc task id validation; the win32 case fold had no test; backoff clamp, active-lease restore, tamper guards, irreversible plumbing and the global budget were under-tested; the random DAG property never held concurrent leases; goal and scheduler id ordering used different comparators.
- Limitation: core API only; worker launch, report/validation transitions and evidence upload are T032/T033. No durable storage or cross-process lock; `exportState` is a pure snapshot and the caller must reconcile before persisting (T034/T036). Snapshot integrity is structural: the fencing high-water catches a missing or lowered entry, but a consistent rollback of attempts, entries and high-water matches an older valid snapshot, and two instances restored from one snapshot can mint the same token; the hash-chained journal and lock are T034/T036. Options are not in the snapshot; the integrating caller's config is authoritative. `failures` keeps the latest record per task, not an append-only history. A task with no declared write paths never conflicts, so read-only work must be modelled by the caller. The scheduler does not enforce run/task deadlines or turn budgets from `policy`. Only Windows was executed; Linux/macOS and macOS case-insensitive volumes remain CI/platform work.

### T032 — BLOCKED (core worker runtime verified; live lanes blocked)
- Evidence: `docs/evidence/T032/`; owner leader.
- Added `packages/core/src/ports/native-task.ts` and `packages/core/src/workers/`: strict Zod schemas for a lane plan, read-only native Task request/handle/events, worker handles/records/outcomes and six mailbox messages; a bounded `Mailbox`; the `WorkerRuntime` state machine; `FakeNativeTask`; and a narrow `Scheduler.report` transition plus `complete` on a reported task.
- A claim sends `assign`, launches the transport, sends `ack` and only then calls `Scheduler.start`; a launch or acknowledgement failure releases the lease without consuming an attempt. The pump renews the lease on each event and on a bounded timer, sends a coalesced mailbox heartbeat, and records a pass through `Scheduler.report` (`reported`, live lease) or a failure through `Scheduler.fail`. The leader must verify the reported evidence and call `complete` with the same owner and token.
- Lane selection is native Task only for a task with no write paths and a read-only role; a read-only role with write paths is rejected, and a native plan cannot carry a write tool, model, autonomy or effort. Engine plans for read-only work remain allowed. A malformed plan releases its lease.
- Stale reaping reconciles leases and marks only owned workers whose task lease is gone or reassigned as `stale`, sends `stop`, aborts the stream and interrupts the recorded handle. A foreign runtime cannot wait on or stop it. Stop is idempotent, releases an unstarted lease without an attempt and cancels a running task. Timeouts and transports that end without a result now stop the recorded handle before `wait` returns, so a retry cannot race a still-running native Task.
- Native Task events carry the canonical `schemaVersion`/`eventId`/`at` envelope but remain a distinct lane vocabulary because a native Task has no Droid session reference. The native lane admits only the fixed `NATIVE_READ_ONLY_TOOLS` baseline (`Read`, `Grep`, `Glob`, `LS`, `WebSearch`, `FetchUrl`); connector, tracker and agent-control tools are rejected. Result summaries are sanitized and bounded to 500 characters before they reach the mailbox or worker record. Mailbox reads are deep copies, and restore rejects a message whose run id differs from the state run.
- Scheduler addition: `report` requires a running or reported task and the live lease; it merges evidence ids, rejects a merge above the 256-id cap as `invalid-input`, and is idempotent. `complete` accepts `running` or `reported`, removes the lease and completes. T032 adds two scheduler cases, so that suite is now 28; the T031 receipt remains the record of its 26-case state.
- Deterministic fixture `docs/evidence/T032/flow.txt` observes both lanes reaching `reported` with mailbox `assign+ack+heartbeat+report`, leader completion after verification, a stale engine worker reaped with one interrupt then retried, heartbeat renewal preventing a reap, a foreign `unknown-worker` with zero interrupts, a stale native worker stopped with zero engine interrupts, lane rejection with the task left `ready`, sanitized stop reason and cancellation. It was reproduced twice with SHA-256 `c8ee427d6e0b20726e83f238f8da9275ee01bfa0035b465f1a6e803fe9414218`.
- Tests: 17 worker cases and 28 scheduler cases (45 targeted); default suite 59 files passed / 1 skipped and 668 tests passed / 5 skipped (673). Gates: format, lint, typecheck, test, build (28 generated plugin files, no drift), `check:plugin` and `verify:plugin` all exit 0.
- Independent review found and we fixed: a timed-out or invalid-event worker abandoned its native handle; a report whose merged evidence overflowed the schema cap was misclassified as lease loss; the native port lived in the workers feature instead of `ports/`; native events lacked the canonical envelope; summary text reached the mailbox unsanitized; mailbox reads aliased stored report arrays and restore accepted a foreign-run message; the fake native bridge reserved a task id forever, blocking native retries; the five-name write denylist did not cover connector or tracker tools; heartbeat renewal was duplicated; `Mailbox.get`, `FakeNativeTask.launchedTaskIds`, the unused fake clock and a redundant plan input alias were dead API; a low mailbox limit could start a worker that could not record its terminal report; and literal `schemaVersion: 1` initialization ignored `SCHEMA_VERSION`. The ARCHITECTURE claim that the runtime proves worktree containment was narrowed to lane routing; cwd binding is T033.
- Retained after review: `WorkerRecord` remains a worker-lifecycle view distinct from the T012 `AgentRecord`; mailbox messages are transport records, not the run journal (T034); `lane`, `backend` and `handle.kind` stay explicit so a corrupt persisted record is rejected; the worker lease mirror is a snapshot, but every scheduler mutation still verifies owner and fencing token; `policy: 'read-only'` stays an explicit native-bridge contract. A stopped or finished native session can be relaunched for a retry; the fake models that instead of reserving the task id forever.
- Limitation: BLOCKED on the T003/T015 live SDK credential and the T004 native Task policy gate. The engine lane is a `FakeEngine` contract with backend `sdk`, not a live model, stream or cancellation; the native lane is OMD's bridge contract with `FakeNativeTask`, not a Droid Task invocation. No production leader, CLI, hook or plugin consumes the runtime yet (T033/T046). Mailbox state is in memory; durability, locking and crash recovery are T034/T036. A pass is a claim: evidence ids are not verified here, and the reported lease must be completed within its TTL. Timers use the host clock; only Windows 11 was executed. No prompt, transcript, token, secret or raw SDK error is stored.

### T033 — VERIFIED (core integration leader; live worker lane remains blocked)
- Evidence: `docs/evidence/T033/`; owner leader.
- Added `GitPort.cherryPick` and the owned-checkout `GitPort.reset`, `ports/integration.ts` with the `IntegrationWorkspacePort` contract, `platform/integration-workspace.ts`, and `packages/core/src/integration/` with strict request schemas, a typed `IntegrationError`, and the serialized `IntegrationLeader`. Both destructive Git operations refuse the main working tree.
- `integrate` requires a reported task whose live lease owner and fencing token match the request. It loads the T030 record and requires the same run/task and a `ready` status, calls `WorktreeManager.verifyScope(worktreeId, resultCommit)` so `HEAD` is exactly the result and every changed path is inside the declared scope, then separately requires `GitPort.status` on the worker path to have no uncommitted files. A committed result reports `clean:false` from `verifyScope` because that flag means "no changes"; the leader must not use it as "no uncommitted files". Evidence that is missing, stale, not `pass`, or bound to another run/task/base/plan revision is rejected. A present evidence `resultCommit` must match; the field stays optional because the worktree scope check independently binds the result commit.
- Calls are queued so one leader applies patches in order. Each run has one integration checkout under `.omd/integration/run-<runId>` on branch `omd/integration-<runId>`, created from the worktree base. `NodeIntegrationWorkspace` canonicalises the repository, contains every existing parent segment against symlinks/junctions, refuses a foreign repository and never touches the user checkout. It also tracks checkouts created by that adapter and rejects a cold adapter, a different run/base, or a dirty existing checkout instead of adopting it. The worker commit is cherry-picked with a fixed expected head; a conflict is aborted by the adapter and blocks the task without running the aggregate gate. The leader rechecks checkout cleanliness and head immediately before each pick.
- The aggregate validator runs in the integration checkout, not the worker checkout, with the run, task, plan revision, repo base, integration path and expected result commit. The returned evidence is schema-validated and must be a pass for the same run/task/base/plan/result commit. The leader renews the lease at one third of its TTL while the gate runs and aborts if renewal fails; it rechecks cancellation before picking, before evidence recording and before completion. A fail/unknown/invalid/unbound result, an abort, an evidence-recording failure or a scheduler completion failure resets the owned checkout to the previous head and removes untracked validator output. A failed reset marks the leader `integration-broken`; every later call fails closed and never completes the task. After a successful completion the checkout is reset to the integration commit and cleaned before the next task; failure to clean blocks the leader. Completion happens only after a passing aggregate result, and the task receives the reported evidence ids plus the aggregate evidence id when the registry writer is available. A read-only native result has no commit and is outside this integration path.
- Deterministic fixture `docs/evidence/T033/flow.txt` observes `workerStatusBefore=reported`, a changed integration head, the aggregate validator in the integration path with the result commit bound, `taskAfter=completed`, a dirty worker rejected with zero validator calls, a conflict left `reported` with zero validator calls, a failing validator rolled back to the base and left `reported`, and a failed rollback followed by `integration-broken`. It was reproduced twice with SHA-256 `e16ae560b54976381d60a3a10b0a0a49d286d1abf0595d8dac4003ae512b3b0e` (701 bytes LF).
- Tests: 11 integration-leader cases and 10 port cases; real Git opt-in covers cherry-pick, reset with untracked cleanup, conflict abort, main-checkout refusal, workspace create/reuse/remove, cold-adapter refusal and dirty-workspace refusal. Full gates: typecheck, lint, format, build (28 plugin files, no drift), `check:plugin`, `verify:plugin`, `pnpm test -- --maxWorkers=4` (60 files passed / 1 skipped; 680 tests passed / 7 skipped) and the opt-in Git cases all exit 0. The default 12-worker suite hit five unrelated Windows `EBUSY` temp-cleanup failures; the same files passed serially and in the four-worker run.
- Independent review found and we fixed: `verifyScope.clean` was misread, rejecting every real committed result; dirty worker checkouts were not checked; `reset`/`cherry-pick` could target the main checkout; an un-abortable cherry-pick could leave residue; the workspace adapter trusted any existing checkout and a stale head; fixture output was not schema-validated or bound to the result commit; a long aggregate gate could outlive the lease; cancellation was not rechecked around the pick, evidence write and completion; a failed `close` dropped the only handle; completed validator output was not cleaned; and duplicate evidence-reader/clock declarations plus unused `newBranch`/`isIntegrationError` API were removed.
- Retained after review: one integration checkout per run with an in-memory queue, not a cross-process lock; a typed `reset` operation exists only for the leader-owned checkout and refuses the main checkout; evidence `resultCommit` remains optional because no current validator adapter populates it; the aggregate registry write is an optional capability so the leader still works with a read-only registry; the narrow integration evidence-reader contract and local freshness/path defenses remain; real Git remains an opt-in test because process startup is slow on this host.
- Limitation: T032 remains BLOCKED on the live SDK credential and native Task policy, so this proves the leader contract with fake workers and real Git, not a live end-to-end worker. The aggregate validator is injected; command-validator execution is T037. Integration state and the queue are in memory: a crash after cherry-pick but before completion can leave the owned checkout ahead of the scheduler. A cold adapter now rejects that orphan instead of reusing it, but T036 recovery and T046 CLI must reconcile and clean it before retrying. Two processes have no shared serializer; the adapter ownership map makes the second fail closed rather than share a checkout. The lease heartbeat covers the aggregate gate; if the cherry-pick itself outlives the lease, renewal fails and the patch is rolled back. Only Windows 11 was executed; Linux/macOS Git/worktree behavior remains T059. No prompt, transcript, token, secret or raw SDK error is stored.

### T034 — VERIFIED (core loop; bridge and final gates are injected contracts)
- Evidence: `docs/evidence/T034/`; owner leader.
- Added `packages/core/src/ultragoal/` with a typed error, strict bridge-result and final-gate schemas, and the serialized `UltragoalLoop`; added `FakeTeamBridge` and `FakeGoalFinalGates` in testing.
- The loop validates the supplied plan card before dispatch, loads the T029 goal, and returns an already completed goal idempotently after validating binding. Ready tasks are ordered by priority and stable id, capped by `maxParallel` (default 1, maximum 8), and greedily skip write-scope overlaps using an injected platform (segment-aware, win32/darwin case-folded). A no-write task never conflicts. This is advisory to the bridge; T031/T030 remain the enforcement boundary.
- Every selected task is checkpointed `running` before the bridge call. The loop reloads the current ledger revision before every outcome and checkpoints `completed`, `blocked` or `failed`. A completed result needs unique evidence ids that the T029 store re-reads and binds. Rejected completion evidence becomes a failed task. On abort or an unexpected mid-batch error, every still-running task in the batch is settled `blocked` or `failed` before the error propagates; a crash or concurrent writer can still prevent settlement (T036).
- Bridge summaries and error messages are not persisted. Checkpoints use fixed `task <id> <status>` summaries. A mixed failed/blocked batch reports `failed`. `retryFailed`/`retryBlocked` are opt-in and respect attempt budget; blocked/failed results return `remainingTaskIds` and do not run final gates. `maxTasksPerRun` counts dispatched tasks and bounds one call.
- Abort is forwarded to the bridge and final gates. A running batch is settled `blocked`, then the loop throws `aborted`; the final gate is rechecked before completion. The loop serializes its own runs (second call `busy`) but has no cross-process lock.
- All non-superseded tasks must be completed before final gates. The injected `GoalFinalGates` runner must execute cleanup, post-clean verification, final targeted verification and independent code/architecture review and return persisted evidence ids. The evidence schema is derived from `completeGoalInputSchema`; `NodeGoalStore.complete` enforces freshness, chronological order, independent approvals and invariants. A missing runner, invalid shape, missing approval or stale record leaves the goal active.
- Deterministic fixture `docs/evidence/T034/flow.txt` observes a three-task DAG completing with `firstGoalMaxParallel=2`, one final gate call, both independent reviewers, and a missing-evidence story left failed with the goal active. Reproduced twice with SHA-256 `0c535774d26e2952eb7d453b490307164646d7e5cd4f4c57b4679500689e06cf`.
- Tests: 21 loop cases cover DAG order, parallel cap, write-scope serialization, blocked/failed resume, both retry options, missing task evidence, missing gate runner, invalid gate shape, missing architect approval, single and parallel abort settlement, mixed status, malformed bridge results, run serialization, ledger privacy for thrown errors and returned summaries, bounded resume, completed-goal no-op, invalid config and unbound plan cards. Targeted goal + loop run: 41 passed. Full `pnpm test -- --maxWorkers=4`: 61 files and 701 tests passed, 1 file with 7 cases skipped, exit 0. `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm check:plugin` and `pnpm verify:plugin` all exit 0; the bundle is current at 28 files.
- Independent review found and we fixed: a parallel abort or mid-batch error stranded sibling tasks in `running`; bridge prose could reach the ledger and the privacy test read the wrong artifact; `io` was collapsed into caller input; a mixed batch used the last outcome's status; platform branching was hardcoded; the final-gate schema duplicated the completion vocabulary; completed goals skipped plan binding; config defaults were duplicated; and `FakeGoalFinalGates` lived in the wrong fake file. The docs now state that the bridge is a seam, not T031/T033 wiring.
- Retained after review: the bridge and gate runner are injected contracts; the loop cannot prove a bridge integrated a result; there is no deadline, resource budget, `cancelled` result vocabulary or cross-process lock (T032/T036); the goal completion schema has no separate final integration-proof field; the write-scope check is advisory. Real command/review adapters are T037/T038/T039.
- Limitation: T034 proves orchestration and ledger safety with fakes, not a live team, model, worktree or integration. T032 is blocked on the live SDK/native Task gates and T033 is not wired into the loop. A crash or a concurrent writer can leave running work, and a hung bridge can hold the active slot until the caller aborts; T036 owns recovery, deadlines and cancellation vocabulary. Only Windows 11 was executed.

### T035 — VERIFIED (core orchestration; phase drivers are injected contracts)
- Evidence: `docs/evidence/T035/`; owner leader.
- Added `packages/core/src/autopilot/` with typed errors, strict request/config/handoff/verdict schemas and the mandatory `Autopilot` state machine. The request reuses the interview fact schema; the interview handoff is bound to the parent, project root, brief, profile, canonical spec path and exact spec bytes.
- The plan handoff must be review mode, bind the current interview and canonical plan path, match the canonical plan summary and card bytes, carry an approved independent review and pass `authorizePlanExecution`. Execution reloads the goal from the injected T029 store and uses `assertPlanBinding` (including scope) plus remaining/executed task checks; only a completed goal reaches QA. QA must bind the same goal, revision, plan digest and card digest, with evidence required for pass/replan.
- QA replans re-enter interview or plan with feedback, are bounded at 0–5 (default 2), and stop as blocked on repeated plan or spec bytes. One instance serializes its own runs; abort is checked around every phase and rethrown as `aborted`; other phase failures are `phase-failed` with no phase message in the public error. No source, worktree, host goal, publish or permission side effect occurs here.
- Tests: 19 autopilot cases cover the real persisted interview/plan/Ralplan/goal path, phase order, parent/root/brief/profile/spec/plan binding, missing approval, unpersisted goal, QA binding/evidence, successful second-cycle replan, both no-progress guards, budget, busy-slot release, pre-run and in-flight abort, phase failure privacy and invalid request/config. Targeted autopilot + ultragoal + conformance: 49 passed. Full `pnpm test -- --maxWorkers=4`: 62 files and 720 tests passed, 1 file with 7 cases skipped, exit 0. `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm check:plugin` and `pnpm verify:plugin` all exit 0; the bundle is current at 28 files.
- Independent review found no P0/P1. Fixed after review: the interview brief/profile was not bound to the request; `repoFacts` accepted a range the interview contract rejects; the execution status duplicated the canonical ultragoal enum; the plan summary and plan binding were re-derived instead of using `buildPlanSummary`/`assertPlanBinding`; phase failure, in-flight abort, busy-slot release and request-fact validation were untested.
- Retained after review: the phase drivers are injected contracts; the autopilot cannot prove a QA driver actually read its evidence; completed goals are never reopened by a later QA failure; phase history is not persisted. Production CLI/hook and a live model/worker remain T046/T032/T037.
- Limitation: this proves the core orchestration contract with real persisted child artifacts and a real `UltragoalLoop` completion, not a live autopilot command. There is no phase deadline, resource budget, cross-process lock or crash resume (T032/T036), and QA evidence existence/status is T037. `docs/PARITY_MATRIX.md` keeps the `/omd-autopilot` skill surface `NOT BUILT` until CLI wiring. Only Windows 11 was executed.
