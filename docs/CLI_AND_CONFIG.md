# CLI and configuration contract
Native Droid public flags are separately in DROID_CAPABILITIES.md. Prefix slash skills /omd-* to avoid built-in command conflicts; optionally add unprefixed aliases only after checking native conflicts (e.g. /review, /skills, /plan). Never shadow /cancel or native policy controls. Skills that cause edits are explicit user-invocable, not auto-routing by default. The implemented companion commands are listed below; unmarked rows remain proposals for their owning tasks.

## User surface
/omd-autopilot, /omd-deep-interview, /omd-ralplan, /omd-plan, /omd-ultragoal, /omd-team, /omd-ultraqa, /omd-autoresearch, /omd-best-practice-research, /omd-performance-goal, /omd-visual-ralph, /omd-design, /omd-analyze, /omd-code-review, /omd-ai-slop-cleaner, /omd-git-master, /omd-ask, /omd-wiki, /omd-skill, /omd-hud, /omd-doctor, /omd-setup, /omd-cancel, /omd-configure-notifications. Internal worker not directly invocable. Deprecated aliases return migration guidance.

## Companion CLI
The read-only `omd plan card --project <absolute-path> --plan <plan-id> [--base <branch>] [--branch <name>] [--research <id>] [--json] [--require-approved]` command is implemented. It composes the plan, optional Ralplan session and optional research artifact, prints the card and exits `3` if `--require-approved` is set while independent review is missing. It does not create a branch, worktree or source edit.

T046 adds a bounded operator surface. `omd status [run-id|goal-id]` reads a run snapshot or verifies a goal ledger and never writes or repairs state; a goal read also refuses to repair a stale or missing root projection. A prefix that matches more than one run or goal is an error with exit `7`, and an implicit selection with more than one target is also ambiguous. `omd cancel <run-id>` writes the durable stop marker and metadata through `RunCancelStore`, reports `workersStopped: 0`, refuses a completed run, and leaves worker settlement to the owning runtime. `omd resume <run-id>` classifies eligibility only: an untrusted cancel state or expired/invalid lock is `3`, a stop intent is `4`, an active lock is `7`, and a blocked or failed run needs `--authorize`; it does not dispatch work. `omd goal status [goal-id]` is read-only, while goal mutations remain typed core API calls. `omd ultragoal status` is an alias. `omd team status/start/resume/shutdown` reports the live-worker T032 blocker and does not mutate state. JSON successes go to stdout; JSON errors go to stderr with exit `2` for input, `3` for blocked/not found, `4` for cancelled and `7` for ambiguous/busy. `--project` defaults to the current directory for these operator commands. These commands do not parse or create private Droid state.

| Command | Contract | State |
|---|---|---|
| omd setup --scope project/user [--merge-agents] | preview changes, explicit scope, preserve user config and managed region, --no-merge-agents/--clear-merge-agents-policy | proposal |
| omd doctor [--live] [--json] | read-only diagnostics default, consent for real auth smoke | proposal |
| omd update / uninstall | preview owned changes; no unapproved publish; scoped; preserve user content | proposal |
| omd launch / exec | start native Droid with explicit supported argv; optional named worktree; no default bypass | proposal |
| omd status [run-id\|goal-id] [--run id] [--goal id] [--json] | read-only snapshot or verified goal status; ambiguous selection errors | implemented |
| omd resume <run-id> [--authorize] [--json] | classify lock, stop intent and authorization; no dispatch yet | implemented classification |
| omd cancel <run-id> [--reason text] [--json] | durable stop intent; no unrelated process kill | implemented |
| omd team status/start/resume/shutdown | start bounded team, report actual worker IDs, no mutation from status | blocked by T032 |
| omd goal status [goal-id] [--json] | verified goal ledger status; no repair | implemented |
| omd ultragoal create/steer/checkpoint/complete | typed goal artifacts, revision validation; leader only | proposal (core API exists) |
| omd mission plan/run/status/resume/mark/rerun | ordered prompt batch runner, no dependency on Factory Missions | proposal |
| omd session search/export/usage/friction/timeline/turns/compare | local sanitized metrics, unknown coverage noted | proposal |
| omd supervision [--no-analyze] | local diagnostic report; never automatic public filing | proposal |
| omd wiki list/query/add/lint/read/delete | local markdown; destructive delete preview/consent | proposal |
| omd ask <provider> | opt-in external advisor, sanitized scope and artifact; no dependency for core | proposal |
| omd sparkshell -- <argv...> | bounded safe shell-native inspection and optional summary; no raw eval | proposal |
| omd code-intel diagnostics | TypeScript compiler diagnostics including global; exit status distinguish invocation vs found errors | proposal |
| omd hud [--watch] | standalone read-only TUI/JSON; no patching Droid terminal | proposal |
| omd notifications test/disable | explicit channel and amount; secrets through refs only | proposal |

The T029 goal manager is a core `NodeGoalStore` with `.omd/goals/<goalId>/` revisions and a hash-chained ledger. It validates an approved plan-card authorization, imports the task DAG, applies append-only steering, records evidence-bound checkpoints and enforces the strict completion gate. `omd goal status` uses a read-only store mode that verifies the ledger and refuses to repair a stale root projection; typed mutations, including caller role ownership, remain core API or later CLI work. The core API does not create a run, branch, worktree or source edit.

Exit codes: 0 success (for status, successful read); 1 failure; 2 invalid input/config; 3 blocked/unsupported/not found; 4 cancelled; 5 verification failed; 6 timeout/budget; 7 conflict/state ownership (including ambiguous selection). Diagnostics command may return 0 when report valid even with found errors, report status field distinguishes. JSON stdout only, human progress stderr; errors use the same output convention. No auto fallback from blocked permission to unsafe flags.

## OMD config
Location project .omd/settings.json or user ~/.omd/settings.json; explicit path optional. This is not .factory/settings.json. Validate unknown keys, config precedence explicit run args > project > user > defaults, all clamped by native Droid/organization. Native settings untouched unless scoped explicit setup; no secret fields or arbitrary eval. Resolve effective config in doctor; redact sensitive references. Example examples/omd.settings.example.json. Version schema; migration backup and rollback; unsupported version fail closed. Model overrides role > tier > inherit, availability validation; optional explicit fallback list with consent. SDK configuration separate from settings JSON. In native custom droid frontmatter model: inherit and tools: read-only for analysis; only use supported reasoningEffort separately when explicit model validated.

## Typed operations
MCP or CLI state mutations require runId/revision/artifact and role ownership, verify cwd and scope. State methods get, list, append, create, steer, checkpoint, status/cancel. No tool accepting arbitrary executable string or unrestricted file path. Expose state read-only by default. Agent calls do not create authority; user and host permission boundaries unchanged.
