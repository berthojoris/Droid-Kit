# PRD — Oh My Droid
Version: 1.0 proposal | Target: Droid-native plugin, not replacement coding agent.

## Problem and outcome
Large coding jobs lose intent after context compaction, run with ambiguous scope, over-orchestrate, or declare done without tests. Build a native plugin that performs durable specification, consensus planning, partitioned execution, review and verifiable completion while observing Droid's permissions. Developers install once, run workflows as slash skills, optionally inspect an operator CLI. Primary persona: Windows 11 developer using Git Bash, Kotlin KMP, Next.js/Laravel/Rust repositories; secondary: Linux/macOS teams and CI operators.

## Goals
- Parity of all active/internal OMX catalog workflows and supported operator surfaces at snapshot; equivalent behavior, not byte-for-byte reproduction.
- Local-first durable workflow with resume, cancel, evidence, cost limits; zero dependency on Codex, tmux or external provider CLI for core.
- Integrate native Droid skills, droids, hooks, model routing, tool restrictions, SDK/exec and optional MCP; preserve existing settings/instructions.
- Multi-model role routing, scoped Git worktrees, independent quality checks and deterministic reporting.
- One installable plugin, optional companion CLI, clear docs/license and self-diagnostics.

## Non-goals and boundaries
No private Droid API reverse engineering, no credential copying, no reproduction of Codex TUI or proprietary interfaces, no guaranteed model availability or exact API parity. No new model training/provider, no default production deployment, no automatic issue publication. No Missions dependency (deprecated), optional Workstreams behind capability gating. Native Codex goal, native tmux HUD, OpenAI-specific tool IDs and prompts replaced with independent equivalents. Deprecated OMX skills retain migration message only; not silently revive unsafe legacy behavior. Cross-provider advisors optional.

## User journeys
1. Install marketplace plugin and run /omd-doctor. Check engine/auth, actual skills, permissions, state access and basic real request with permission; no destructive changes.
2. Clear task: use Droid directly or /omd-plan. Vague task: /omd-deep-interview, reply to user questions, /omd-ralplan for reviewed plan; /omd-ultragoal executes accepted objective and checkpoints. /omd-autopilot orchestrates stages without routine pauses where safe.
3. Parallel independent work: /omd-team; leader plans DAG, workers have disjoint files/worktrees, report results, leader integrates. Failed worker retried within limits. Cancel/resume preserves artifacts and stops own processes.
4. Quality: /omd-ultraqa tests adversarial paths; /omd-code-review independent review; /omd-visual-ralph uses approved reference and visual evidence; /omd-performance-goal validates explicit benchmark contract.
5. Operator checks status, timeline, cost data, logs, wiki, notifications; no externally visible effects by default.

## Functional requirements
| ID | Requirement | Acceptance summary |
|---|---|---|
| R01 | Plugin discoverable at user/project scope with commands, droids, hooks, SKILL.md, catalog | Install from packaged fixture, discover each active role/skill; native names preserved |
| R02 | Scoped setup/update/uninstall, preserve AGENTS and settings, backups | Repeated setup idempotent; dirty managed region conflicts stop; uninstall removes only owned block |
| R03 | Engine feature discovery and adapter (SDK preferred, exec fallback) | contract tests, invalid/missing API diagnostic, real smoke with authorized account |
| R04 | Model/reasoning routing, BYOK and per-role caps | verified ID and tool policy; unavailable model produces typed blocker; native org policy respected |
| R05 | Durable workspace state, claims, leases, journaling, evidence | replay after crash; monotonic revision, stale claim rejected, no duplicate side effects |
| R06 | Deep Interview, Plan, Ralplan, best-practice research | concrete requirements and verified independent plan reviews; no implementation in plan-only |
| R07 | Autopilot and Ultragoal | phase progression with genuine prerequisites; final completion requires gates, not a model message |
| R08 | Team and internal worker protocol | bounded parallel DAG, isolation, task/worker status, retry/resume/shutdown; integration conflict blocks |
| R09 | UltraQA, code-review, anti-slop, performance goals | runnable verification, negative tests, independent review, explicit evaluator, clean rollback |
| R10 | Visual Ralph / Design | approved reference, screenshot reproducibility and threshold contract, DESIGN.md, interaction checks |
| R11 | Autoresearch | script validator or independent architect evaluator, citations and output artifact |
| R12 | Analyze, git-master, ask, wiki, skill | read-only analysis, controlled Git, opt-in external advisor, searchable Markdown, safe skill management |
| R13 | CLI, state/cancel/doctor/HUD, mission batch | documented commands, JSON and human output, safe status/read-only and cancel, batch order |
| R14 | Session search/export/usage/friction/timeline/turn/compare/supervision | truthful coverage/unknown metrics, privacy/redaction, no automatic issue publication |
| R15 | Notifications, OpenClaw/Clawdbot, provider integrations | opt-in channels, redacted content, retry/de-dupe, test delivery and disable |
| R16 | Tool utilities/compatibility | lsp diagnostics, shell summary, optional CodeGraph, MCP opt-in; no deprecated explore command |
| R17 | Platform and isolation, concurrency | Windows Git Bash/PowerShell, Linux/macOS; no nm/tmux required; independent run roots and clear recovery |
| R18 | Legacy migration and optional Workstreams | deprecated aliases explain replacement; permission/capability gates; disabled by default |
| R19 | Packaging, licensing, docs, install smoke | exact package contents, MIT notices for reused material, reproducible build, release CI |
| R20 | Security/privacy, cost controls, cancellation | no secrets/external writes by default; bounded retries; tests for unsafe input/permissions; user stop respected |

## Non-functional targets (proposed, revise after baseline benchmarks)
- Core state operations P95 <100ms on local disk for 1k tasks; 10k event replay <3s; no artificial model latency target.
- Default parallel workers 3; hard configurable cap 8; retries 2 per worker except QA max 5; 30-minute task deadline and 120-minute run deadline as configurable starting defaults. Run budget by time/turns/cost if available; missing cost never interpreted as zero. Before increasing limits, explicit configuration/approval.
- Durable journal has fsync/atomic snapshots; no concurrent lost updates; recover unclean shutdown. Logs rotate and respect configurable retention (default 14 days) except pinned evidence; secrets redacted. No automatic telemetry.
- No destructive global changes. No mandatory cloud/network beyond normal Droid/provider operation. Windows paths containing spaces/Unicode.
- Completion gate: no failed/running required task, evidence tied to source revision, independent reviewer, targeted tests and post-cleanup verification. If integration live smoke unavailable, status experimental, not production-ready.
