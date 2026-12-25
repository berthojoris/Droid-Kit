# Parity matrix — OMX 0.28.5 baseline
Scope is catalog and public documented surfaces, not every internal source implementation/test. Status is NOT BUILT unless the native surface is generated and tested; BUILT names any remaining implementation scope in the row. Categories/status are from OMX templates/catalog-manifest.json blob SHA 328d6adb1046ea321b73609d80e97acdd0b039ff. Native replacements are functional, not exact internal parity. Workflows Wxx in WORKFLOWS.md; tasks Tnnn in TASK.md. All required rows must be verified or documented as accepted equivalent before v1.

## Skill inventory (33 catalog records)
| OMX | Upstream status | DroidKit surface (proposed) | Implementation | Task | Status |
|---|---|---|---|---|---|
| autopilot | active | /dk-autopilot | W05: Core orchestrator + generated skill/command (`dk-autopilot-workflow`) | T035 | BUILT |
| ralph | deprecated | migration to /dk-ultragoal | W15: legacy catalog + `dk-migration-guide`, no resurrected runtime | T056 | BUILT |
| ultrawork | deprecated | migration to /dk-team | W15: legacy catalog + `dk-migration-guide`, no resurrected runtime | T056 | BUILT |
| team | active | /dk-team | W06: Contract core + generated skill/command; live SDK/Task lane blocked by T032 | T031–T033 | BUILT (live blocked) |
| ultraqa | active | /dk-ultraqa | W07: Core validator loop + generated skill/command | T037 | BUILT |
| autoresearch | active | /dk-autoresearch | W11: Core round validator + generated skill/command | T043 | BUILT |
| autoresearch-goal | deprecated | migration to /dk-autoresearch | W15: legacy catalog + `dk-migration-guide`, no resurrected runtime | T056 | BUILT |
| performance-goal | active | /dk-performance-goal | W12: local repeated-trial evaluator with a noise limit, regression gate and digest-verified artifact; production benchmark probe remains future wiring | T042 | BUILT |
| pipeline | deprecated | migration to /dk-autopilot | W15: legacy catalog + `dk-migration-guide`, no resurrected runtime | T056 | BUILT |
| ultragoal | active | /dk-ultragoal | W04: Core goal ledger/loop + generated skill/command | T029,T034 | BUILT |
| plan | active | /dk-plan | W02: Core plan engine + generated skill/command | T024 | BUILT |
| ralplan | active | /dk-ralplan | W03: Core sequential Planner/Architect/Critic + generated skill/command | T025 | BUILT |
| deep-interview | active | /dk-deep-interview | W01: Core interview engine + generated skill/command | T023 | BUILT |
| best-practice-research | active | /dk-best-practice-research | W11: Core dated primary-source research + generated skill/command | T026 | BUILT |
| analyze | active | /dk-analyze | W13: Core ranked read-only analysis + generated skill/command | T027 | BUILT |
| ai-slop-cleaner | active | /dk-ai-slop-cleaner | W09: Core regression-gated cleaner + generated skill/command | T039 | BUILT |
| code-review | active | /dk-code-review | W08: Core dual-lane review + generated skill/command | T038 | BUILT |
| visual-ralph | active | /dk-visual-ralph | W10: Core consent/semantic/a11y evaluator + generated skill/command; live Playwright adapter future work | T041 | BUILT |
| design | active | /dk-design | W10: repo-owned DESIGN.md with structural validation and interaction/accessibility guidance; visual implementation remains T041 | T040 | BUILT |
| git-master | alias | /dk-git-master | W13: Core git safety gate + generated skill/command + CLI check | T044 | BUILT |
| ask | active | /dk-ask | W13: Core opt-in advisor gate + generated skill/command + CLI check | T045 | BUILT |
| cancel | active | /dk-cancel | W14: Durable cancel store/CLI + generated skill/command | T036 | BUILT |
| doctor | active | /dk-doctor | W14: Core evaluator + CLI static check + generated skill/command | T022 | BUILT |
| wiki | active | /dk-wiki | W14: Core wiki search/lint/secret guard + generated skill/command | T052 | BUILT |
| skill | active | /dk-skill | W14: Core reserved-name guard + generated skill/command | T052 | BUILT |
| hud | active | /dk-hud | W14: Core read-only renderer + CLI + generated skill/command | T051 | BUILT |
| omx-setup | active | /dk-setup | W14: Core setup/update/uninstall + dry-run CLI + generated skill/command | T020–T021 | BUILT |
| configure-notifications | active | /dk-configure-notifications | W14: Core opt-in gateway + CLI check + generated skill/command | T053 | BUILT |
| configure-discord | merged | migration to /dk-configure-notifications | W15: legacy catalog + `dk-migration-guide`, no resurrected runtime | T056 | BUILT |
| configure-telegram | merged | migration to /dk-configure-notifications | W15: legacy catalog + `dk-migration-guide`, no resurrected runtime | T056 | BUILT |
| configure-slack | merged | migration to /dk-configure-notifications | W15: legacy catalog + `dk-migration-guide`, no resurrected runtime | T056 | BUILT |
| configure-openclaw | merged | migration to /dk-configure-notifications | W15: legacy catalog + `dk-migration-guide`, no resurrected runtime | T056 | BUILT |
| worker | internal | internal | W06: Internal protocol contract; live SDK/Task lanes blocked by T032 | T032 | BLOCKED (live) |

## Role inventory (30 catalog records)
| OMX role | Status | Target Droid role or migration | Policy / tier | Task |
|---|---|---|---|---|
| explore | active | dk-explore | read-only / light | T017 |
| analyst | active | dk-analyst | read-only / heavy | T017 |
| planner | active | dk-planner | read-only / heavy | T017 |
| architect | active | dk-architect | read-only / heavy | T017 |
| debugger | active | dk-debugger | scoped tools / medium | T017 |
| executor | active | dk-executor | scoped tools / medium | T017 |
| team-executor | internal | dk-team-executor | scoped tools / medium | T017 |
| verifier | active | dk-verifier | read-only / heavy | T017 |
| style-reviewer | merged | dk-code-reviewer | read-only / heavy | T056,T017 |
| quality-reviewer | merged | dk-code-reviewer | read-only / heavy | T056,T017 |
| api-reviewer | merged | dk-code-reviewer | read-only / heavy | T056,T017 |
| security-reviewer | deprecated | dk-code-reviewer | read-only / heavy | T056,T017 |
| performance-reviewer | merged | dk-code-reviewer | read-only / heavy | T056,T017 |
| code-reviewer | active | dk-code-reviewer | read-only / heavy | T017 |
| dependency-expert | active | dk-dependency-expert | scoped tools / medium | T017 |
| test-engineer | active | dk-test-engineer | scoped tools / medium | T017 |
| quality-strategist | merged | dk-verifier | read-only / heavy | T056,T017 |
| build-fixer | deprecated | dk-debugger | scoped tools / medium | T056,T017 |
| designer | active | dk-designer | scoped tools / medium | T017 |
| writer | active | dk-writer | scoped tools / medium | T017 |
| qa-tester | merged | dk-test-engineer | scoped tools / medium | T056,T017 |
| git-master | active | dk-git-master | scoped tools / medium | T017 |
| code-simplifier | internal | dk-code-simplifier | scoped tools / medium | T017 |
| researcher | active | dk-researcher | read-only / heavy | T017 |
| product-manager | merged | dk-analyst | read-only / heavy | T056,T017 |
| ux-researcher | merged | dk-designer | scoped tools / medium | T056,T017 |
| information-architect | merged | dk-designer | scoped tools / medium | T056,T017 |
| product-analyst | merged | dk-analyst | read-only / heavy | T056,T017 |
| critic | active | dk-critic | read-only / heavy | T017 |
| vision | active | dk-vision | read-only / heavy | T017 |
Vision is subject to model image capability. Test and verifier roles use scoped executable validators via trusted runtime; read-only agent never gets unauthorized file mutation. All records listed; merged roles do not imply separate agents. Final prompt content designed for Droid, not verbatim upstream copy.

## Public runtime/operator surfaces
| OMX feature | DroidKit adaptation | Task |
|---|---|---|
| npm install / setup / scope / merge policy | plugin bundle + optional CLI, backups and managed ownership | T020,T061 |
| plugin marketplace discovery, native TOMLs | Factory manifest, Markdown droids; remove OMX-specific TOML/paths | T017,T018 |
| update cadence/deferred auto update | explicit update default; optional opt-in deferred update, pin and rollback | T021,T062 |
| hooks disable/removal | only OMD-owned registrations; disable without destroying user hooks | T019,T021 |
| native Codex lifecycle hooks | Droid lifecycle adapter, no fabricated PostCompact/SubagentStart | T019 |
| oom/false-green doctor | actual auth smoke, CLI/profile/settings/model checks | T022 |
| direct/auto/tmux/detached-tmux launcher, HUD | native Droid launch/exec, standalone HUD; tmux not required, old launch flags explanatory legacy | T046,T051,T056 |
| madmax/yolo/high/xhigh flags | documented Droid autonomy+reasoning; never automatically bypass guardrails | T010,T012,T046 |
| concurrent sessions / OMX_ROOT isolation | per-run DroidKit roots, explicit independent ownership | T009,T036 |
| worktree launch, dirty worktree safeguards | Git worktree adapter, no auto stash/reset | T030 |
| team worker count/roster/worktree/mailbox/worker takeover | SDK sessions/Task + durable own mailbox, leases and safe interrupt; no tmux paste | T031–T033,T051 |
| Team resume/status/shutdown (status observational) | stable JSON read-only status, durable cancel and resume classification; live team lifecycle remains blocked by the T032 worker gate | T036,T046 |
| Ultragoal ledger/revision/strict gate/steer | native local ledger, strict evidence, plan changes; read-only goal status is wired, mutations remain core API | T029,T034,T046 |
| /goal default aggregate/per-story | DroidKit goal IDs and aggregate/subtask tracking; no private Codex API | T029 |
| mission queue runner / dry-run / mark / rerun | sequential local prompt batch with exact-input fingerprint, mission lock, attempt evidence, cancellation/deadline and manual reconciliation; plan/control/dry-run implemented, live engine run blocked by T032, not Factory Missions | T047 |
| supervision | scoped read-only diagnostics and optional analysis/drafts; no default publish | T050 |
| session search/export/friction/usage | own sanitized events, coverage unknown where native unavailable | T048 |
| session timeline/turns/compare | matched tool events, bounded durations, failure/unknown comparison | T049 |
| HUD minimal/focused/full, worker roster | standalone monitor, no native terminal patch | T051 |
| provider advisors | authorized local Claude/Gemini/Throng, artifact, optional | T045 |
| native model tiers / env / config | Droid light/medium/heavy plus validated per-role setup; no Codex names assumed | T012,T017 |
| notifications and OpenClaw gateway | opt-in event adapters, webhook/CLI, privacy/dedupe | T053 |
| Guardex HUD compatibility | optional read-only guard status adapter if installed and authorized; not native feature | T051,T055 |
| wiki Markdown search/lint / auto capture | DroidKit local wiki, secret-safe lifecycle | T052 |
| Sparkshell | bounded safe argv shell inspection + opt-in summary; no Rust sidecar required | T054 |
| omx explore (removed) | native read-only explorer; migration notice | T056 |
| TS LSP diagnostics | compiler diagnostics per directory/files/global | T054 |
| CodeGraph env modes shared/local/off | optional discovered repo index; no auto-index | T054 |
| optional MCP/apps compatibility | native plugin MCP with minimal schemas; app-specific unavailable surfaces documented | T055 |
| visual image generation continuation | native/user-approved ref; optional verified generator adapter; no reconstruction of proprietary UI | T041 |
| geo benchmark / documentation localization | optional reproducible benchmark spec and translation roadmap, not runtime parity | T063,T066 |
| legacy skill/role aliases beyond catalog | previous README/skills documentation (W15) | T056 |
| factory Workstreams (not OMX) | optional platform-native feature; no dependency for core | T057 |

## Release accounting
For every row append actual version/OS, test ID, evidence source SHA, status (VERIFIED / EQUIVALENT / LEGACY GUIDANCE / BLOCKED / OPTIONAL DISABLED) and reason. Full parity label requires owner approval of equivalents, all required tests and explicit unsupported limits. Never mark all based solely on this matrix or mocked tests.
