# Parity matrix — OMX 0.28.5 baseline
Scope is catalog and public documented surfaces, not every internal source implementation/test. Status is NOT BUILT unless the native surface is generated and tested; BUILT names any remaining implementation scope in the row. Categories/status are from OMX templates/catalog-manifest.json blob SHA 328d6adb1046ea321b73609d80e97acdd0b039ff. Native replacements are functional, not exact internal parity. Workflows Wxx in WORKFLOWS.md; tasks Tnnn in TASK.md. All required rows must be verified or documented as accepted equivalent before v1.

## Skill inventory (33 catalog records)
| OMX | Upstream status | OMD surface (proposed) | Implementation | Task | Status |
|---|---|---|---|---|---|
| autopilot | active | /omd-autopilot | W05: Rewrite orchestrator, carry phase artifacts | T035 | NOT BUILT |
| ralph | deprecated | migration to /omd-ultragoal | W15: legacy guidance, no resurrected runtime | T056 | NOT BUILT |
| ultrawork | deprecated | migration to /omd-team | W15: legacy guidance, no resurrected runtime | T056 | NOT BUILT |
| team | active | /omd-team | W06: Replace tmux/mailbox runtime with SDK and native Task where appropriate | T031–T033 | NOT BUILT |
| ultraqa | active | /omd-ultraqa | W07: Validator loop, dynamic E2E | T037 | NOT BUILT |
| autoresearch | active | /omd-autoresearch | W11: Validator-backed research | T043 | NOT BUILT |
| autoresearch-goal | deprecated | migration to /omd-autoresearch | W15: legacy guidance, no resurrected runtime | T056 | NOT BUILT |
| performance-goal | active | /omd-performance-goal | W12: local repeated-trial evaluator with a noise limit, regression gate and digest-verified artifact; production benchmark probe remains future wiring | T042 | BUILT |
| pipeline | deprecated | migration to /omd-autopilot | W15: legacy guidance, no resurrected runtime | T056 | NOT BUILT |
| ultragoal | active | /omd-ultragoal | W04: Replace Codex Goal API with OMD evidence ledger | T029,T034 | NOT BUILT |
| plan | active | /omd-plan | W02: Native skill & read-only role | T024 | NOT BUILT |
| ralplan | active | /omd-ralplan | W03: Sequential independent role checks | T025 | NOT BUILT |
| deep-interview | active | /omd-deep-interview | W01: Parent questions + persisted ambiguity | T023 | NOT BUILT |
| best-practice-research | active | /omd-best-practice-research | W11: Bounded upstream evidence | T026 | NOT BUILT |
| analyze | active | /omd-analyze | W13: Read-only agent | T027 | NOT BUILT |
| ai-slop-cleaner | active | /omd-ai-slop-cleaner | W09: Scoped edits, regression gate | T039 | NOT BUILT |
| code-review | active | /omd-code-review | W08: Independent reviews, source hash | T038 | NOT BUILT |
| visual-ralph | active | /omd-visual-ralph | W10: Playwright/reference/evidence; no Codex imagegen dependency | T041 | NOT BUILT |
| design | active | /omd-design | W10: repo-owned DESIGN.md with structural validation and interaction/accessibility guidance; visual implementation remains T041 | T040 | BUILT |
| git-master | alias | /omd-git-master | W13: Git-safe local actions | T044 | NOT BUILT |
| ask | active | /omd-ask | W13: Optional local advisors | T045 | NOT BUILT |
| cancel | active | /omd-cancel | W14: Native interruption and own state | T036 | NOT BUILT |
| doctor | active | /omd-doctor | W14: Actual smoke and scoped diagnosis | T022 | NOT BUILT |
| wiki | active | /omd-wiki | W14: Markdown wiki keyword search | T052 | NOT BUILT |
| skill | active | /omd-skill | W14: Native discovery + owned authoring | T052 | NOT BUILT |
| hud | active | /omd-hud | W14: Standalone read-only monitor | T051 | NOT BUILT |
| omx-setup | active | /omd-setup | W14: omd-setup; scope, merge, upgrade | T020–T021 | NOT BUILT |
| configure-notifications | active | /omd-configure-notifications | W14: Unified adapter with explicit destinations | T053 | NOT BUILT |
| configure-discord | merged | migration to /omd-configure-notifications | W15: legacy guidance, no resurrected runtime | T056 | NOT BUILT |
| configure-telegram | merged | migration to /omd-configure-notifications | W15: legacy guidance, no resurrected runtime | T056 | NOT BUILT |
| configure-slack | merged | migration to /omd-configure-notifications | W15: legacy guidance, no resurrected runtime | T056 | NOT BUILT |
| configure-openclaw | merged | migration to /omd-configure-notifications | W15: legacy guidance, no resurrected runtime | T056 | NOT BUILT |
| worker | internal | internal | W06: Internal protocol, not slash skill | T032 | NOT BUILT |

## Role inventory (30 catalog records)
| OMX role | Status | Target Droid role or migration | Policy / tier | Task |
|---|---|---|---|---|
| explore | active | omd-explore | read-only / light | T017 |
| analyst | active | omd-analyst | read-only / heavy | T017 |
| planner | active | omd-planner | read-only / heavy | T017 |
| architect | active | omd-architect | read-only / heavy | T017 |
| debugger | active | omd-debugger | scoped tools / medium | T017 |
| executor | active | omd-executor | scoped tools / medium | T017 |
| team-executor | internal | omd-team-executor | scoped tools / medium | T017 |
| verifier | active | omd-verifier | read-only / heavy | T017 |
| style-reviewer | merged | omd-code-reviewer | read-only / heavy | T056,T017 |
| quality-reviewer | merged | omd-code-reviewer | read-only / heavy | T056,T017 |
| api-reviewer | merged | omd-code-reviewer | read-only / heavy | T056,T017 |
| security-reviewer | deprecated | omd-code-reviewer | read-only / heavy | T056,T017 |
| performance-reviewer | merged | omd-code-reviewer | read-only / heavy | T056,T017 |
| code-reviewer | active | omd-code-reviewer | read-only / heavy | T017 |
| dependency-expert | active | omd-dependency-expert | scoped tools / medium | T017 |
| test-engineer | active | omd-test-engineer | scoped tools / medium | T017 |
| quality-strategist | merged | omd-verifier | read-only / heavy | T056,T017 |
| build-fixer | deprecated | omd-debugger | scoped tools / medium | T056,T017 |
| designer | active | omd-designer | scoped tools / medium | T017 |
| writer | active | omd-writer | scoped tools / medium | T017 |
| qa-tester | merged | omd-test-engineer | scoped tools / medium | T056,T017 |
| git-master | active | omd-git-master | scoped tools / medium | T017 |
| code-simplifier | internal | omd-code-simplifier | scoped tools / medium | T017 |
| researcher | active | omd-researcher | read-only / heavy | T017 |
| product-manager | merged | omd-analyst | read-only / heavy | T056,T017 |
| ux-researcher | merged | omd-designer | scoped tools / medium | T056,T017 |
| information-architect | merged | omd-designer | scoped tools / medium | T056,T017 |
| product-analyst | merged | omd-analyst | read-only / heavy | T056,T017 |
| critic | active | omd-critic | read-only / heavy | T017 |
| vision | active | omd-vision | read-only / heavy | T017 |
Vision is subject to model image capability. Test and verifier roles use scoped executable validators via trusted runtime; read-only agent never gets unauthorized file mutation. All records listed; merged roles do not imply separate agents. Final prompt content designed for Droid, not verbatim upstream copy.

## Public runtime/operator surfaces
| OMX feature | OMD adaptation | Task |
|---|---|---|
| npm install / setup / scope / merge policy | plugin bundle + optional CLI, backups and managed ownership | T020,T061 |
| plugin marketplace discovery, native TOMLs | Factory manifest, Markdown droids; remove OMX-specific TOML/paths | T017,T018 |
| update cadence/deferred auto update | explicit update default; optional opt-in deferred update, pin and rollback | T021,T062 |
| hooks disable/removal | only OMD-owned registrations; disable without destroying user hooks | T019,T021 |
| native Codex lifecycle hooks | Droid lifecycle adapter, no fabricated PostCompact/SubagentStart | T019 |
| oom/false-green doctor | actual auth smoke, CLI/profile/settings/model checks | T022 |
| direct/auto/tmux/detached-tmux launcher, HUD | native Droid launch/exec, standalone HUD; tmux not required, old launch flags explanatory legacy | T046,T051,T056 |
| madmax/yolo/high/xhigh flags | documented Droid autonomy+reasoning; never automatically bypass guardrails | T010,T012,T046 |
| concurrent sessions / OMX_ROOT isolation | per-run OMD roots, explicit independent ownership | T009,T036 |
| worktree launch, dirty worktree safeguards | Git worktree adapter, no auto stash/reset | T030 |
| team worker count/roster/worktree/mailbox/worker takeover | SDK sessions/Task + durable own mailbox, leases and safe interrupt; no tmux paste | T031–T033,T051 |
| Team resume/status/shutdown (status observational) | stable JSON read-only status, durable cancel and resume classification; live team lifecycle remains blocked by the T032 worker gate | T036,T046 |
| Ultragoal ledger/revision/strict gate/steer | native local ledger, strict evidence, plan changes; read-only goal status is wired, mutations remain core API | T029,T034,T046 |
| /goal default aggregate/per-story | OMD goal IDs and aggregate/subtask tracking; no private Codex API | T029 |
| mission queue runner / dry-run / mark / rerun | sequential local prompt batch with exact-input fingerprint, mission lock, attempt evidence, cancellation/deadline and manual reconciliation; plan/control/dry-run implemented, live engine run blocked by T032, not Factory Missions | T047 |
| supervision | scoped read-only diagnostics and optional analysis/drafts; no default publish | T050 |
| session search/export/friction/usage | own sanitized events, coverage unknown where native unavailable | T048 |
| session timeline/turns/compare | matched tool events, bounded durations, failure/unknown comparison | T049 |
| HUD minimal/focused/full, worker roster | standalone monitor, no native terminal patch | T051 |
| provider advisors | authorized local Claude/Gemini/Throng, artifact, optional | T045 |
| native model tiers / env / config | Droid light/medium/heavy plus validated per-role setup; no Codex names assumed | T012,T017 |
| notifications and OpenClaw gateway | opt-in event adapters, webhook/CLI, privacy/dedupe | T053 |
| Guardex HUD compatibility | optional read-only guard status adapter if installed and authorized; not native feature | T051,T055 |
| wiki Markdown search/lint / auto capture | OMD local wiki, secret-safe lifecycle | T052 |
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
