# AGENTS.md — Oh My Droid

## Mission
Build an independent, Droid-native workflow plugin in TypeScript. Implement documented behavioral parity with OMX 0.28.5 baseline; do not imply official affiliation. Read TECHSTACK.md, PRD.md, PLAN.md, TASK.md and docs/PARITY_MATRIX.md before touching code. User instructions and host/organization policy take precedence over this file.

## Autonomous execution (bounded)
- Treat an explicit implementation request as authorization for routine reversible, scoped actions: inspect files, install pinned dependencies, build, run local tests, repair failures, create local worktrees and update documentation.
- Continue through milestones without routine approval if host permissions permit. Ask only for essential ambiguity, missing credentials, externally visible publish/push/deploy, irreversible changes, privacy-sensitive transmission, security boundary or cost increase beyond approved budget.
- Never bypass sandbox, org policy, permission dialogs, user cancellation or host denied operations. No default unsafe flags, no token extraction. A prompt, generated receipt or local state never grants permission.
- For unrelated dirty work, preserve it; never reset/clean/stash automatically. Do not touch production or run remote actions without explicit authorization.
- When an item is blocked, mark BLOCKED with evidence and safe next action; complete independent items. Bounded retries and timeout; do not loop forever, fake green or hide failure. A stopped run stays stopped until explicit resume.
- Use parallel agents only if supported and authorized; partition by file/worktree, designate a single integrator. Sequential dependencies remain sequential; no worker spawns recursive workers. Never fan out unboundedly.

## Operating process
1. Inspect repo and actual supported Droid SDK/CLI versions, `droid --version`, `droid exec --help`, `droid exec --list-tools`; inspect relevant official docs and pinned upstream baseline. Do not invent API fields/flags. Run T001 first.
2. Read task ID, requirements and acceptance criteria; identify state ownership, data sensitivity and test approach. Record assumptions in ADR or task notes.
3. Small reversible changes in scoped branch; isolate writers in separate worktrees. Coordinate lock/lease with scheduler; tests precede completion.
4. Implement, run targeted tests, lint/typecheck/build and integration tests when available; document skips with precise reason and scope.
5. Self-review, then independent reviewer for critical/concurrency/security workflows; address findings, rerun impacted tests.
6. Update TASK.md with status, changed files, proof (commands, exit codes, artifact hashes), and parity matrix. Never mark COMPLETE without gates. Retain logs without secrets.
7. Report remaining limitations and decisions.

## Coding standards
- TypeScript strict, no implicit any, explicit public types and exhaustive discriminated unions; validate external JSON/JSON-RPC/SDK, CLI arguments and persisted schema at boundary with Zod. No unsupported casts to hide errors.
- ESM package, Node LTS, pnpm lockfile frozen in CI. Separate pure core from platform integration. Dependency direction core <- ports <- adapters <- CLI/plugin. Inject fs/clock/process/engine for deterministic tests.
- Use argv-based spawn (shell:false), no interpolation of user strings in shell commands. Normalize real paths, symlink/junction defenses, spaces/Unicode/CRLF support, atomic writes and lock fencing. Do not depend on bash/tmux/psmux/WSL for default local runtime.
- One canonical schema and event vocabulary. Avoid hidden state behind prompts. Session IDs opaque; never parse private files or depend on undocumented APIs. Validate SDK results, exit status and actual artifacts.
- Implement cancel, deadline, MAX attempts, max concurrency, and resource budget at every execution boundary. Idempotent restart; no duplicate publish/worker launch on uncertain result.
- Logs sanitized, no prompt/transcript by default; no secrets in config, commit, shell argv, notifications, logs, wiki or tests. use env references/keychain/native Droid auth.
- Support Windows 11, Ubuntu LTS and macOS; CI tests on all. Keep platform-specific branching in adapters.
- Tests: unit and contract tests with mocked Droid, real integration smoke separately opt-in (requires authorized account). Never assert that mocked tests establish real runtime compatibility.

## Agent roles
Leader/orchestrator owns plan, state transitions and integration. Planner/architect/critic/reviewer/explore/researcher are read-only. Executor/team-executor/debugger/test-engineer/designer modify only assigned scope; git-master may create local commits only with scope permission. Verifier runs checks against immutable evidence. Critic cannot approve its own output. Models: inherit by default; use documented light/medium/heavy routing, explicit role IDs only after discovery. Repo policy preference for code implementation and PR review: GPT-6.2 Sol if available and authorized; if unavailable, do not silently substitute, report and use configured approved fallback. Never assume model entitlement.

## Definition of done
All task acceptance conditions pass; exact code diff reviewed; no leaked secrets; rollback documented; docs/manifest sync validated; no pending workers; no claimed unsupported parity; test evidence recorded. Must pass release gate described in docs/RELEASE.md before shipping.
