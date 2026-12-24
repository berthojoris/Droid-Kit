# Proposed CLI and configuration contract
These are design proposals, not existing implemented commands. Native Droid public flags are separately in DROID_CAPABILITIES.md. Prefix slash skills /omd-* to avoid built-in command conflicts; optionally add unprefixed aliases only after checking native conflicts (e.g. /review, /skills, /plan). Never shadow /cancel or native policy controls. Skills that cause edits are explicit user-invocable, not auto-routing by default.

## User surface
/omd-autopilot, /omd-deep-interview, /omd-ralplan, /omd-plan, /omd-ultragoal, /omd-team, /omd-ultraqa, /omd-autoresearch, /omd-best-practice-research, /omd-performance-goal, /omd-visual-ralph, /omd-design, /omd-analyze, /omd-code-review, /omd-ai-slop-cleaner, /omd-git-master, /omd-ask, /omd-wiki, /omd-skill, /omd-hud, /omd-doctor, /omd-setup, /omd-cancel, /omd-configure-notifications. Internal worker not directly invocable. Deprecated aliases return migration guidance.

## Companion CLI
The read-only `omd plan card --project <absolute-path> --plan <plan-id> [--base <branch>] [--branch <name>] [--research <id>] [--json] [--require-approved]` command is implemented. It composes the plan, optional Ralplan session and optional research artifact, prints the card and exits `3` if `--require-approved` is set while independent review is missing. It does not create a branch, worktree or source edit. The other commands below remain proposals until their tasks land; T046 owns the broader operator CLI.

| Command | Contract |
|---|---|
| omd setup --scope project/user [--merge-agents] | preview changes, explicit scope, preserve user config and managed region, --no-merge-agents/--clear-merge-agents-policy |
| omd doctor [--live] [--json] | read-only diagnostics default, consent for real auth smoke |
| omd update / uninstall | preview owned changes; no unapproved publish; scoped; preserve user content |
| omd launch / exec | start native Droid with explicit supported argv; optional named worktree; no default bypass |
| omd status [run-id] --json | read-only snapshot; ambiguous selection asks |
| omd resume <run-id> | reconcile lock/session, validate plan and evidence, resume only eligible run |
| omd cancel <run-id> | request cancellation; gracefully stop own tracked jobs; no receipt needed |
| omd team start/status/resume/shutdown | start bounded team, report actual worker IDs, no mutation from status |
| omd ultragoal create/status/steer/checkpoint/complete | typed goal artifacts, revision validation; leader only |
| omd mission plan/run/status/resume/mark/rerun | ordered prompt batch runner, no dependency on Factory Missions |
| omd session search/export/usage/friction/timeline/turns/compare | local sanitized metrics, unknown coverage noted |
| omd supervision [--no-analyze] | local diagnostic report; never automatic public filing |
| omd wiki list/query/add/lint/read/delete | local markdown; destructive delete preview/consent |
| omd ask <provider> | opt-in external advisor, sanitized scope and artifact; no dependency for core |
| omd sparkshell -- <argv...> | bounded safe shell-native inspection and optional summary; no raw eval |
| omd code-intel diagnostics | TypeScript compiler diagnostics including global; exit status distinguish invocation vs found errors |
| omd hud [--watch] | standalone read-only TUI/JSON; no patching Droid terminal |
| omd notifications test/disable | explicit channel and amount; secrets through refs only |

The T029 goal manager is a core `NodeGoalStore` with `.omd/goals/<goalId>/` revisions and a hash-chained ledger. It validates an approved plan-card authorization, imports the task DAG, applies append-only steering, records evidence-bound checkpoints and enforces the strict completion gate. Typed `omd ultragoal` CLI/MCP wiring, including caller role ownership, remains T046; the core API does not create a run, branch, worktree or source edit.

Exit codes proposed: 0 success (for status, successful read); 1 failure; 2 invalid input/config; 3 blocked/unsupported; 4 cancelled; 5 verification failed; 6 timeout/budget; 7 conflict/state ownership. Diagnostics command may return 0 when report valid even with found errors, report status field distinguishes. JSON stdout only, human progress stderr. No auto fallback from blocked permission to unsafe flags.

## OMD config
Location project .omd/settings.json or user ~/.omd/settings.json; explicit path optional. This is not .factory/settings.json. Validate unknown keys, config precedence explicit run args > project > user > defaults, all clamped by native Droid/organization. Native settings untouched unless scoped explicit setup; no secret fields or arbitrary eval. Resolve effective config in doctor; redact sensitive references. Example examples/omd.settings.example.json. Version schema; migration backup and rollback; unsupported version fail closed. Model overrides role > tier > inherit, availability validation; optional explicit fallback list with consent. SDK configuration separate from settings JSON. In native custom droid frontmatter model: inherit and tools: read-only for analysis; only use supported reasoningEffort separately when explicit model validated.

## Typed operations
MCP or CLI state mutations require runId/revision/artifact and role ownership, verify cwd and scope. State methods get, list, append, create, steer, checkpoint, status/cancel. No tool accepting arbitrary executable string or unrestricted file path. Expose state read-only by default. Agent calls do not create authority; user and host permission boundaries unchanged.
