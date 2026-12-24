# Architecture and engineering design

## Boundary
```mermaid
flowchart TD
 U[User in Droid CLI] --> P[Native plugin skills and droids]
 P --> C[OMD runtime facade]
 H[Native hooks] --> C
 O[Optional omd CLI / MCP] --> C
 C --> S[Workflow state and policy]
 C --> E[Scheduler and evidence]
 E --> D[Droid adapter SDK or exec]
 D --> F[Factory runtime and configured models]
 E --> G[Git worktree / validators]
 S --> J[Local journal and snapshots]
```
Native Droid owns models, sessions and effective permissions; OMD owns workflow intent, task DAG, artifacts, evidence, and cancel/retry bookkeeping. No attempt to change host goal state. Engine-neutral core supports only actual Droid engine in production; fake engine for tests. No model role may bypass host.

## Package boundaries
- core: Domain entities, workflow transitions, DAG validation, scheduler, lease fencing, policy, budget, validation, event projection. No SDK imports or direct process spawn.
- droid-adapter: capability probe, session create/resume/stream/interrupt, exact role/model/tool options; normalize events, sanitize; SDK primary, exec fallback. Live SDK types and flags checked at T001. A Task adapter uses parent native Task; unsupported lifecycle is explicit.
- filesystem/git-adapter: canonical root, atomic JSON, append journal, own file registry, locks, worktree creation/integration, subprocess tree cleanup.
- plugin facade: generated manifest, skills and droids; native hooks parse strict input, resolve session run, call service bounded. No heavy or network work in synchronous hook. MCP optional stdio facade with typed, scoped operations.
- cli: setup, doctor, launch/status/cancel/resume, plan/mission and diagnostics; exit codes and JSON stable. Dashboard reads state only. Integrations: separate notification, advisory, Workstreams, wiki adapters.
- testing: dependency injection ports; fake clocks, fake engine and process runner; platform fixtures.

## Proposed internal API (not Factory API)
```ts
type Capability = 'session' | 'stream' | 'interrupt' | 'tools' | 'worktree' | 'vision' | 'usage' | 'workstreams';
interface EnginePort {
  discover(): Promise<CapabilityReport>;
  start(spec: AgentSpec, signal: AbortSignal): Promise<SessionRef>;
  resume(ref: SessionRef, spec: AgentSpec, signal: AbortSignal): Promise<SessionRef>;
  events(ref: SessionRef, signal: AbortSignal): AsyncIterable<EngineEvent>;
  interrupt(ref: SessionRef): Promise<void>;
}
interface StatePort {
  read(runId: string): Promise<RunSnapshot>;
  append(runId: string, expectedRevision: number, event: WorkflowEvent): Promise<number>;
}
interface ValidatorPort {
  evaluate(spec: ValidatorSpec, context: RunContext, signal: AbortSignal): Promise<Evidence>;
}
```
AgentSpec constrains role, cwd, allowed tools, model ID, autonomy, effort, timeout, task ID, prompt reference. SessionRef holds opaque ID/backend; never includes keys. All messages are versioned and schema-validated. Distinguish model reports from verified check results.

## Storage design
```
.omd/
  settings.json             # OMD-owned config, no keys
  registry.json             # run index only; derived/rebuildable
  runs/<uuid>/
    brief.md spec.md plan.md
    snapshot.json           # projection at event rev
    events.jsonl            # append-only source of truth
    lock.json               # lease + owner + fencingToken
    tasks/<id>.json         # derived materialized view only
    evidence/<id>.json      # immutable bound evidence
    agents/<id>.json        # sanitized ID/session mapping
    logs/                   # redacted + rotation
  wiki/
```
Run identity binds canonical project path + Git common dir + worktree + run UUID. OMD state separate from .factory and .omx. State root outside checkout allowed via explicit configuration, avoid repo tracking via .gitignore. Separate per-run directories; never use shared global writable session pointer by default. JSONL events include schemaVersion, eventId, runId, revision, UTC time, actor, type, payload, previous hash; hash chain diagnostic not cryptographic authorization. Fsync writes; atomic temp+rename in same volume; test Windows sharing violations. A partial final journal line is quarantined, prior valid prefix restored; corruption earlier in journal stops and requires explicit recovery. Snapshot rebuilt from journal; no mutation of immutable proof. Atomic lock with nonce/PID/start identity and heartbeat; stale PID alone insufficient to reclaim, fencing revision rejects expired owner. One integrator and one event writer. Commands are idempotent via operation ID; uncertain outcomes reconcile against engine/session/worktree before retry.

## Workflow state machine
Run: created -> clarifying -> planning -> reviewing-plan -> ready -> executing -> verifying -> reviewing-code -> completed.
Allowed alternatives: planning/advisory -> planned (no edits); any active -> blocked/failed/cancelling -> cancelled; blocked/failed -> resumed after explicit authorization as needed; completed/cancelled terminal (new run for continuation). Evidence-backed replan increments plan revision and invalidates stale dependent evidence; retain old events. Stop hooks only ask to continue if active, owned and bounded; no locks after terminal.
Task: pending -> ready -> leased -> running -> reported -> validating -> completed; failed retry -> ready (attempt+1); blocked, cancelled, superseded. Dependency cycle rejected at import. If a required dependency fails, downstream blocked. Completion only by leader, not worker. Heartbeat, lease expiry, bounded retry/backoff; no automatic rerun of external irreversible operation.
Worker: created -> started -> working -> reported -> stopped; errors/stale/orphan monitored; task assignment and scoped worktree in worker contract. User stop triggers cancellation and waits bounded, kills only own tracked processes after graceful interrupt; never global process-kill.

## Scheduler
Topological sort DAG, choose ready tasks by priority then stable ID; limit concurrency and resource budget. Tasks declare write paths and dependencies; conflict graph detects overlap (including rename, generated lockfiles). For pure analysis, native Task can be used concurrently; for writes, SDK/exec session in dedicated git worktree off pinned base. Worktree starts with committed changes only; if dirty, ask to snapshot explicitly or serially handle authorized changes, never stash. Worktree names deterministic safe slug+UUID; path controlled, no symlink escape. Worker returns patch/commit and test evidence. Leader checks base, diff, scope and signatures, integrates sequentially, resolves or reports conflicts, reruns aggregate tests. Never auto-push. Keep failed worktree for inspection; clean only own clean worktrees by opt-in/approved cleanup.

## Worktrees
`WorktreeManager` pins every writer to the discovered `HEAD`, rejects an explicit base that is not that commit, and refuses to create when the main checkout has tracked, staged or untracked changes. It never stashes, resets or checks out the caller's tree; the caller must resolve local work explicitly. Each owned worktree lives under a controlled root inside the repository (default `.omd/worktrees/<worktreeId>/`), with an exclusive creation record next to a `repo/` checkout. The root is walked segment by segment with `lstat`, so a symlink or junction cannot redirect creation; the capability branch is generated as `omd/<task-slug>-<id-prefix>` unless a validated `omd/` name is supplied. A `ready` record binds repository root, common dir, base, branch, path and task write paths.
Status and committed-diff checks compare every changed repository-relative path with the recorded write scope, case-folded on Windows. A violation is reported before any integration, even though the worktree remains intact for inspection. Cleanup is per owned record and non-forced by default; a dirty worktree requires an explicit `force`, and removal keeps the branch ref so commits are not lost. The adapter runs Git with argv and `shell:false`, never executes a stash, and refuses to remove the main working tree.

## Evidence schema
evidenceId, run/task IDs, plan revision, repo base and resulting commit/diff SHA, command argv with secrets redacted, cwd root-relative, started/ended UTC, exitCode, status (pass/fail/unknown/blocked), artifact digest, test results, reviewer identity/session, notes. Artifact existence/hash checked by leader. Review follows independent reviewer + architecture reviewer for final high-risk gates. Plan review receipt binds plan exact bytes and revision; proof is lifecycle evidence not a security permission. If report is stale or different base, invalidate. No report alone closes goal.

## Hook design
Use native hook names/input/output only. SessionStart restore safe context for exact session; UserPromptSubmit parse explicit activation or ignore, distinguish literal docs/code examples and negation; PreToolUse policy checks on OMD-owned task scope only, never relax native; PostToolUse capture limited metadata; Stop/SubagentStop observe state and decide bounded continuation; PreCompact save pointers; SessionEnd cleanup; Notification opt-in. Hooks run concurrently: idempotent event IDs and lock short, no deadlock. User stop may bypass hooks; reconcile on next resume/doctor. Stop output decision:block only if work remains and budget not exhausted; prevent reentry storms with counter/cooldown. Unsupported/malformed input -> diagnostic, don't fake successful gate. Policy failures fail closed within relevant OMD action but cancel/repair remain available. Do not use local hooks as security authority.

The generated hook reads one project-local binding at `.omd/hooks/sessions/<sha256(session_id)>.json`, written by the workflow runtime. The file binds the exact host session to a run, records run status and pending work, and carries `attempts`, `maxAttempts`, `cooldownMs` and `lastContinuationAt`. The hook validates and rechecks that binding under a short directory lock, claims the event id atomically under a `.seen/` directory, increments the attempt counter, and only then prints a Stop block. A missing, foreign, malformed, terminal, cancelled or exhausted binding is a no-op; `stop_hook_active` is an unconditional no-op. Other lifecycle events are observed but emit no decision until their workflows exist. A crash after the claim can lose one continuation (fail-closed) but cannot create an unbounded loop.

## Planning state

Deep Interview is a parent-session state machine, not a prompt-held checklist. Sessions live at `.omd/interviews/<uuid>/session.json` and stay bound to the host parent session id. The persisted scoring record contains the weight set, profile cap, threshold and score version, so an old score can be reproduced after defaults change. One pending question exists at a time, and every dimension must be answered before a below-threshold score becomes ready. The final spec is `.omd/interviews/<uuid>/spec.md`; its digest and size are recorded in state. The store resolves the artifact directory to its real path before writing, rejects symlink/junction redirection, writes the spec before the complete state, and never writes source files.

Plans live at `.omd/plans/<planId>/plan.json` and `plan.md`. The Markdown is the reviewable plan; the record carries revision 0, draft status, mode, run identity, affected paths, dependency order, acceptance criteria with an evidence kind, failure/rollback, risks, complexity, non-goals, assumptions and the SHA-256 of the exact Markdown bytes. The digest is not embedded in the Markdown, so it is not self-referential. Direct plans have no interview source; interview plans require one; review plans may reference one and always set `reviewRequired`. Saving a sourced plan reloads the complete interview, requires its spec path and digest to match, and re-hashes the spec bytes before writing. The store rejects path mismatches and symlink/junction redirection, writes the Markdown before the record, and never executes the plan or writes user source. Independent review receipts and revisions belong to Ralplan.

Ralplan state lives at `.omd/plans/<planId>/ralplan/session.json`. Each iteration keeps an immutable snapshot at `iterations/NNN/plan.md` and `plan.json` plus the receipts that were recorded for that revision. The initial iteration starts in `draft-review` for interactive mode or `architect-review` otherwise. Architect review follows the planner draft, critic review follows architect approval, and interactive mode adds a user draft gate before architect review and a final user gate before approval. Advisory mode ends at `planned`; only interactive approval produces an `approved` session and a handoff record. A receipt binds the plan id, revision, exact Markdown digest, iteration, role, verdict, reviewer and author, findings and deliberate-review fields, and carries its own canonical-body hash. Architect and critic identities must be distinct and differ from the planner; user gates must use an independent identity. A reject or block stops the chain, a reject at the iteration cap blocks as `iteration-cap`, and a critic rejection requires a revised plan. Revision increments by one, advances the root plan, keeps prior snapshots and receipts, and makes every prior receipt stale. Loading verifies the session, each snapshot record and Markdown digest, each receipt hash, and the root plan revision together; a mismatch is rejected rather than repaired. The handoff is lifecycle evidence that the review gates passed, not a permission grant, and Ralplan never edits source files.

Best-practice research lives at `.omd/research/<researchId>/research.json` and `research.md`. The caller supplies the bounded source set with official/upstream, release-note, standard, maintainer or supplemental classification; each source records its URL, publisher, optional version and publication date, access date and the digest of the fetched content. The engine requires at least one primary source, resolves every citation, rejects uncited sources, requires a primary citation for every finding and the recommendation, and checks that a recommendation cannot be supported by a third-party summary alone. It records dated freshness: sources older than the configured age are marked stale, undated sources are marked undated, and the exact Markdown bytes carry a hash-bound handoff to `plan` or `ralplan`. Research never fetches a URL, executes source text or authorizes implementation. Source titles, versions and excerpts are escaped as untrusted data, and the generated handoff always has `executionAuthorized: false`. The record is immutable for a research id, and loading verifies both the recorded hash and a fresh render of the Markdown. Source content digests are caller evidence; this layer does not prove that a remote URL served those bytes.

Planning conformance composes a read-only review card from a persisted plan, its optional Ralplan session and an optional research artifact. The card carries the plan revision and digest, affected paths, testable criteria, risks and every current-iteration review receipt with its hash and reviewer identity. A review-mode plan without a completed Ralplan session is `missing`; an incomplete session is `pending`; a blocked or revision-required session cannot pass. Advisory sessions never authorize execution. Approved cards require architect and critic approvals, plus both user gates for interactive review. The card also derives a branch policy: an `omd/` execution branch distinct from the base and protected branches, a required worktree and no push. `omd plan card` prints the Markdown or JSON card and exits `3` under `--require-approved` when the gate is closed. The card is lifecycle evidence, not a host permission, and never creates a worktree or edits source. A direct or interview plan without independent review is reported as `not-required`, not as an approved review.

Repository analysis lives at `.omd/analysis/<analysisId>/analysis.json` and `report.md`. Findings are ranked from 1 and labelled `evidence`, `inference` or `unknown`, each with a confidence. Evidence findings cite repository paths and line ranges; inferences additionally require a basis; unknowns carry the unresolved question and an optional next probe. The store resolves every cited path inside the project, rejects symlinks and oversized files, and verifies that the recorded excerpt equals the cited source lines. Loading rechecks those lines, so a later source edit invalidates the report instead of leaving stale evidence. The report is diagnostic only: it never edits source, creates a fix plan or grants permission. The same source excerpt is escaped as blockquoted text, and the report binds its exact Markdown bytes by SHA-256.

Goal state lives at `.omd/goals/<goalId>/goal.json`, `ledger.jsonl` and `revisions/NNNNNN/goal.json`. A goal binds a run, the exact approved plan-card authorization, the plan's affected-path scope, the leader identity and the evidence source revision. Its tasks reuse the canonical Task schema, so ids, dependencies, write paths, acceptance criteria, priority, attempts and evidence ids have one vocabulary across the runtime. Creation rejects duplicate or self ids, missing dependencies, cycles, writes outside the approved plan scope and an unapproved plan card. `goal.json` is a projection of the latest immutable revision; every mutation writes an exclusive revision snapshot first, appends a hash-chained ledger entry, then replaces the projection atomically. Loading verifies the ledger chain and every snapshot digest, then checks the root projection against the verified snapshots. A root that is missing or still byte-identical to an older verified revision is repaired from the latest snapshot; arbitrary root content is rejected. Atomic-write temp files are ignored, but a crash between the revision snapshot and the ledger can leave a revision the ledger does not reference, which still fails closed until T036 adds reconciliation.

A checkpoint moves one task through the legal transitions (`pending`/`blocked`/`failed` to `running`; `running` to `completed`/`blocked`/`failed`) only after its dependencies are complete. Starting consumes an attempt; completion requires pass evidence that is bound to the goal run, plan revision and task, and that evidence is re-read from the EvidenceRegistry against the goal's recorded source. A stale source, wrong task, failed record, non-zero exit or missing record blocks the checkpoint and leaves the revision untouched. Steering is append-only: add, split, reorder, revise pending wording, annotate and supersede/rewire are recorded as new revisions; there is no hard delete. Splitting must cover every source write path and acceptance criterion, and a superseded task with dependents needs a replacement so the remaining DAG stays schedulable.

Strict completion requires every non-superseded task to be completed with fresh pass evidence, the same plan card to remain authorized and byte-identical, four distinct goal-scoped evidence records in chronological order (cleanup, post-clean verification, final verification and code review), independent code-review and architecture-review approvals bound to the code-review record, and a proved architecture-invariant entry for each required invariant. Any failed gate throws a blocked completion with the remaining reasons and writes nothing. The goal manager never calls a host goal API, creates a worktree, edits source or pushes. Its ledger is separate from the run journal for now; the evidence source is supplied at creation and is immutable for the goal, so a local actor can mint a goal or point it at an unrelated source. Callers must record task and final evidence against that captured source; advancing the run journal requires a future goal rebind and currently makes the new records stale. This is lifecycle evidence, not a host permission or an authorization capability, and role/authority enforcement belongs to the typed CLI/MCP boundary in T046.

## Observability & limits
Event IDs correlate engine session, task, tool call and duration; data unknown if engine doesn't supply. Budget/time/cost counters monotonic, default 3 workers/max 8, 2 retries, 30min task / 120min run, explicit opt-in for cost increments; hard cancel always wins. Do not promise actual token billing accuracy. Metrics emitted as structured JSON to local disk, no telemetry unless explicit. Document race between SDK turn result and background reports; wait on tracked worker completion instead of result alone.
