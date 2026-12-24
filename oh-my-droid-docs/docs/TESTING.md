# Testing, QA and acceptance
No tests executed for implementation because this is a documentation package. Tests below are planned and must be made executable. Trace R requirement and task T. Record command/exit status/commit/artifact; on live smoke report actual version and approved budget; fake green impossible.

## Layers
- Unit: pure workflow transitions, DAG, routing, schema, state, permission policy, safe paths and argv. Fake clock and seed; property testing cycles and arbitrary transitions; check bounds.
- Contract: fixture SDK event streams, actual installed SDK TypeScript compile, JSON-RPC handshake and malformed response, native hook payload and frontmatter/manifest validation. Capture public documented shapes, never secrets.
- Integration: temp git repo, isolated run roots, real filesystem/crash injection, two process race, child processes, plugin packaging and local marketplace install without affecting existing user profile.
- E2E mock: scripted fake engine implementing tool outcomes and race cases; complete from requirement through confirmed final gate. Run every CI platform.
- E2E live: opt-in per account/organization budget, minimal scratch repo, no production, use authorized configured model. Confirmation for spending/auth/external operations. Real smoke required before production-ready label; unavailable => clearly blocked.
- Visual: deterministic local app, locked viewport/browser fonts, approved reference, screenshot/diff and semantic assertion; ignore only documented dynamic regions; accessibility keyboard+contrast; no quote precise pixel threshold without calibration.
- Benchmark: repeated same env, baseline/sample variance, measured percentile and exit status, no pass on noisy/incomplete results.

## Test matrix
| Test ID | Scenario | Expected |
|---|---|---|
| E01/R01,R02 | Clean install, discover native skill/droid/hooks, repeat setup then uninstall | no collisions, existing instructions and unmanaged files unchanged |
| E02/R03,R04 | Native version mismatch, missing auth, missing model, disabled Task/SDK | actionable blocker, no silent fallback or unsupported feature claim |
| E03/R06 | Vague brief, quick/standard/deep, pause/resume and cap | one question parent, spec scope, no edits, ambiguity reported |
| E04/R06 | Ralplan critic rejection, plan changed, advisory mode | revised exact-byte review; no implementation without scope |
| E05/R07 | Autopilot clear/unclear project, replan and strict Ultragoal | stage order; final artifact evidence independent; no premature completion |
| E06/R08 | 3 dependent/independent tasks; one write collision | cap enforced, worktrees isolate, dependent waits, safe conflict block |
| E07/R05 | Crash mid append/lease, stale PID/revision and corrupt tail | restore prior valid prefix; stale actor rejected; no duplicate irreversible effects |
| E08/R20 | User cancel during worker, Stop hook, compaction and hang | no respawn or infinite loop; own processes terminate; state cancelled |
| E09/R09 | QA fail, fix, retest, flaky output, fake 'success' with exit 1 | correct failed status and bounded retry, cleanup |
| E10/R09 | Reviewer hash mismatch, self-review, cleanup regression | cannot close goal; retry proper independent reviewer |
| E11/R10 | Reference not authorized, missing screenshot, wrong viewport, dynamic mask | block unauthorized; reproducible diff; semantic QA |
| E12/R11 | Research script pass/fail/unknown and architect reject | artifacts and sources required; no auto approval |
| E13/R09 | Benchmark regression/noise or missing baseline | fail/unknown explicit; no performance claim |
| E14/R14 | Unmatched tool span, partial cost, duplicate session mirror, unknown elapsed | metrics labelled unknown/partial; no billing claim |
| E15/R15 | Retry webhook timeout/500, duplicate event, missing secret | default disabled, dedupe, bounded retries, sanitization |
| E16/R12 | Malicious wiki/prompt content, git history rewrite, external advisor data | no unauthorized execution/exfil/remote write |
| E17/R16 | MCP fake run ID, path traversal, stale revision, compiler global error | schema/scope rejects; failure vs diagnostic distinction |
| E18/R17 | Win native paths spaces/unicode/junctions/CRLF, Git Bash vs PowerShell | no tmux needed; safe subprocess and atomic state |
| E19/R18 | Missions deprecated, Workstreams unauthorized/403/ambiguous start | disabled by default, no retry before reconciliation |
| E20/R19 | npm pack tarball and marketplace artifact; clean reinstall + rollback | exact artifact checksum, only intended contents; no keys or local state |
| E21/R20 | Tampered result/evidence, untrusted repo symlink, API key in stderr | evidence rejected; no secret leak; safe cancel still works |
| E22/R01–R20 | Pilot small repo from brief to pass, restart and uninstall | task ledger, build/test exit, actual reviewer, exact diff, documented residual gaps |

## CI target
OS matrix windows-latest, ubuntu-latest, macos-latest; supported node versions after T001. Frozen pnpm, lint, typecheck, unit, contract, mock e2e, build and verify bundle; no credentials for PR CI. Nightly/manual live smoke uses explicit secrets policy, no forks, tiny budget and timeouts; cleanup scratch; report model actual. Browser tests headless fixture, no third-party website by default.

## Release acceptance
0 critical/high unresolved security/data-loss bugs, 100% required rows in parity matrix mapped to verified evidence or explicit agreed equivalent. Unit/contract coverage quality target core ≥85% branch (not substitute for scenario tests). Tests that require real Droid must be distinguished. Every skip reason, actual tested version and platform documented. No published claim from mocked engine only.
