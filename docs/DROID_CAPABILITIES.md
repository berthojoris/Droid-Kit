# Factory Droid capabilities — research baseline 2026-12-24
This is an engineering inventory of relevant public extension surfaces, not a claim every proprietary product setting was inspected. Source IDs D1–D16 in SOURCES.md. Verify exact local version, license, models, organization settings and API type signatures during T001. No live instance was tested.

| Capability | Documented behavior / integration | DroidKit use / limits |
|---|---|---|
| Interactive CLI | normal/spec modes, keyboard approvals, shell mode, /help | keep native TUI; no imitation |
| Spec mode | separate plan model/effort available in exec flags | plan only; DroidKit Ralplan adds review, approval not fabricated |
| User/project context | AGENTS.md and DESIGN.md, .factory settings | scoped append/merge; preserve existing files |
| Skills | recursive SKILL.md discovery, native slash invocation, metadata, plugin root | canonical workflow cards. allowed-tools is metadata (not security enforcement) |
| Custom commands | markdown/slash and executable files; arguments | use prefixed skills by default, avoid reserved names and aliases masking skills |
| Custom Droids | top-level Markdown frontmatter name, model, tools, optional reasoningEffort, mcpServers | role agent definitions, tool scopes; read-only policies enforced by Droid |
| Task | native background calls, result IDs, TaskOutput/TaskStop and resume; parallel calls in same message | fast path for independent read-only lanes; no nested Task/AskUser in subagents; parent takes questions; wait for actual results |
| Agent settings | light/medium/heavy native settings; explicit model bypasses inherited tier | model router resolves actual ID; no fictitious keys or unsupported reasonings |
| BYOK | native custom model settings; custom IDs exact; auth remains with Droid/provider | no own token handling, discover ID; available models vary |
| Hooks | SessionStart, SessionEnd, UserPromptSubmit, PreToolUse, PostToolUse, Stop, SubagentStop, PreCompact, Notification | typed stdin JSON; Stop/SubagentStop block continuation; cancellation/limits; no reliance on Codex-only PostCompact/SubagentStart |
| Hook session semantics | SubagentStop in child, may return older report to parent; user stop can skip hook; SessionStart after compaction | verify actual artifacts + task report; never rely solely on hook; reconcile dead worker |
| Plugin | .factory-plugin/plugin.json, skills/droids/commands/hooks, output styles, mcp.json; marketplace install scoped | use native plugin package. cache is generated and read-only to DroidKit except official installer |
| MCP | named servers, tool allow-list, native config and commands | local state/query bridge optional, do not add broad tools to read-only droid |
| Output styles | native display settings | optional report formatting; not permission/security, no guarantee style in child |
| Headless exec | argv flags: --file, --model, --reasoning-effort, --auto, --cwd, --settings, --session-id, --fork, --only-tools, --add-tools, --remove-tools, --list-tools, --output-format json/stream-jsonrpc/acp | typed fallback; validate versions; default read-only; no default unsafe skip flag |
| JSON-RPC | paired input/output stream-jsonrpc; per-message JSON; protocol version documented | optional transport; older stream-json input deprecated; negotiate capabilities |
| SDK | 0.12 docs: shared daemon, run/session/stream, structured output, tools, approval handling, interrupts, steering | preferred orchestration backend behind port; no assumption of exact method signatures; bound daemon lifecycle |
| Sessions | resume, fork, compact, export via public surfaces where exposed; CLI session IDs | persist own mappings and sanitized events, never parse undocumented transcript/storage |
| Git worktree | --worktree option documented; CLI scoped paths | use Git-controlled isolated worktrees, validate clean base; shared checkout not assumed isolated |
| Autonomy / org policy | off/low/medium/high, enterprise constraints, sandbox and approvals | inheriting policy, never escalate independently; pass explicit capped policy to child |
| Missions | existing /missions and flags but deprecated in favor of Workstreams | legacy optional migration only; don't base core on deprecated API |
| Workstreams | fleet agents, task tracking, environment/computer targets; SDK unstable integrations and REST org access | optional adapter after core, capability/approval gating; cloud costs and sharing consent; desktop local only |
| Remote Control / Droid Computers | remote registered machine, environment provision | optional; not necessary for local DroidKit; don't assume custom model transfers to different machine |
| Status / usage | native /cost, /sessions, /diagnostics, status display; exact data access depends on public SDK | DroidKit local event analytics, explicitly mark unknown metrics |
| Native review | /review and code review | separate DroidKit code-review avoids collision; no external publication by default |
| Automations / integrations | native workflow scheduling and MCP connectors | optional DroidKit export recipe; no schedule registration without consent |
| Windows | plugin hooks can use Git Bash when present; settings hooks use cmd.exe; use executable args and Node | Windows native supported by design; not proof until tests on real OS |
| Privacy | local execution doesn't imply all data local; provider/telemetry/cloud sync policy apply | disclose provider transmission; DroidKit local-only tag where supported, not guarantee of no network |
| Plugin upgrade | repository marketplace add, plugin install/update/uninstall | test packaging from local and clean Git ref; no assumption npm name available |

## Discovery commands (read-only unless explicitly approved)
```sh
droid --version
droid --help
droid exec --help
droid exec --list-tools
droid plugin --help
git --version
node --version
pnpm --version
```
In interactive mode consult /help, /settings, /models (verify actual command), /droids, /skills, /hooks, /plugins, /mcp. Avoid reading secrets or actual customer sessions. Capture sanitized stdout, version, OS, package lock hash. Execute a tiny no-write actual request only after authorized usage; do not claim readiness from version checks.

## Integration recommendation
Use native skill for user intent and custom droid for isolated role. For durable multi-worker jobs, TypeScript scheduler uses SDK sessions with explicit worktree cwd; native Task is optional fast path for read-only substeps. The native plugin invokes bounded local runtime via script or restricted MCP; verify actual path expansion and tool permissions. If SDK has no needed capability, fall back to supported exec with JSON/JSON-RPC or document unavailable. Do not try to mutate hidden Droid state or call speculative APIs. All capabilities in this file are documented, not live-tested.
