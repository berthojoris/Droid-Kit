# Security, privacy and failure model
## Trust boundaries
User/organization/host policy is authority. Repo files, skill contents from remote, model output, transcript, hook args, validator stdout, wiki and tool response are untrusted data. DroidKit state is workflow evidence, not permissions. Preserve stronger Droid restrictions; never grant full access from a local receipt, silence permission prompts or treat allowed-tools metadata as a sandbox.

| Risk | Prevent / detect / recover |
|---|---|
| Prompt injection from source/website/QA fixture | isolate untrusted excerpts; read-only research roles; no following external command instructions; review output |
| Command injection | argv spawn shell:false, no eval, whitelist operations, reject NUL/invalid paths, explicit interpreter for approved script; tool allowlists native |
| Symlink/junction traversal, filename tricks | canonical root/realpath and file identity; path containment check before effects; Windows reparse tests; no recursive deletion without verified owned root |
| Scope/permission escalation | restrict cwd/role/tools, clamp autonomy; no unsafe skip-permissions flag by default; native denial terminal unless user authorizes supported path |
| State tamper, double dispatch, stale evidence | schemas, journal hashes/revisions, lock fencing, source-bound artifacts; reconciliation; no receipt = security auth |
| Secrets and identity | native Droid auth only; optional external advisor API key via approved env; never read or log auth storage, git history or env wholesale; redact URLs/query/secrets |
| Data transfer through notifications/advisors/cloud | default disabled, explicit destination and content scope, redacted preview, opt-in cost and privacy; no automatic issue creation |
| Model overrun/cost | max workers/attempts/duration/turns, explicit budget and stop; missing cost data unknown; no runaway retry |
| Cancel bypass | cancellation token durable, hooks do not activate when cancelled or unowned, bounded graceful interrupt + tracked cleanup; never kill unrelated processes |
| Supply chain | exact lock, source checks, package tarball inspection, no arbitrary auto updates/downloads, reproducible build, third-party notices, restricted release token |
| User code loss | dirty repo preservation, scoped worktree, no automatic reset/stash/rewrite/push; integration conflicts surfaced |
| False completion | actual validator exit+artifact digest, independent review, check all required tasks and workers, no model prose as proof |

## Permission levels
Read-only modes cannot alter source. Planning writes only DroidKit artifacts. Execute modes require explicit scope and effective Droid permission; optional medium/high as user settings, never escalate automatically. Production DB, deploy, remote push, publish, external file upload, credentials, destructive actions require direct approval. Workstreams remote/cloud requires destination/cost/data sharing consent. User can always cancel/recover and inspect local state. Plan approval not tool grant.

## Data retention
Local state sanitized, avoid full transcript by default; summaries and hashes preferred. Default 14-day log retention, explicit cleanup preview; artifacts preserved until user authorizes deletion. No automatic telemetry. Secret scanning on all release artifacts. Redact nested fields, command arguments, headers, URL parameters and logs before writing/sending. Local processing does not mean provider requests stay local; respect Droid privacy and sync settings, do not promise total offline. Document retention and opt-out. No hidden integration or automatic external advisor downloads.

## Incidents
Stop relevant workflow, prevent respawn, preserve sanitized timeline and lock/evidence for diagnosis, notify user, fix and test in scratch. Revoke credentials via native provider if exposed (never print them). Rollback plugin via prior version and compatible state backup; do not overwrite user repo history.
