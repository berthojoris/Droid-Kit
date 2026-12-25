# Delivery status

Every feature has exactly one status. `VERIFIED` in TASK.md refers to the acceptance row of a task, which was often a core contract; it does not mean that a user can run the feature.

| Status | Meaning |
|---|---|
| `CORE` | The engine has contract tests with injected ports. Nothing an installed plugin runs calls that engine; the skill is instructions for the model. |
| `WIRED` | The installed plugin reaches it through `dk`. Tested with real files and Git, but not against the real Droid CLI. |
| `LIVE` | Also ran against the real Droid CLI, with recorded evidence. |

A status goes up only with evidence, and `LIVE` needs a scenario in `scripts/e2e-live.mjs`.

## Feature freeze (2026-12-25)

No new skill, command, role or engine is accepted until every `CORE` row below is wired or removed. Allowed work: bug fixes, tests, documentation, and changes that raise the status of an existing feature.

## Features

| Feature | Status | Proof | Limits |
|---|---|---|---|
| Plugin install, session hook, skill calling the bundled runtime | LIVE | `plugin` scenario | Project scope, Windows 11 only |
| grill-me | WIRED | CLI workflow and plugin bundle tests | Earlier live runs used scripted answers with the previous skill. Interactive choices and the new handoff still need a live run. |
| plan, ralplan | LIVE | `autopilot` (`deliberate` mode) | The user gates of `interactive` mode are covered by scripted tests only |
| ultragoal | LIVE | `plugin` (executed by the host session), `autopilot`, `team` | The "cleanup" gate checks whitespace, conflict markers and a clean tree; it does not clean code |
| team | LIVE | `team` (two parallel workers) | `droid exec` lane only. The core `Scheduler`, `WorkerRuntime` and `IntegrationLeader` are not used by `dk` and stay `CORE` |
| autopilot | LIVE | `autopilot`: process killed during a worker, then resumed to completion | Needs a finalized interview and checks chosen by the user. Replanning after QA stays `CORE` |
| ultraqa, with repair | LIVE | `quality`: a seeded bug was repaired | The only live scenario type was `normal` |
| code-review | LIVE | `quality`: a seeded bug was reported | Reviewers are models and can miss defects |
| cancel | LIVE | `cancel`: a running worker stopped and the run refused to resume | |
| setup, update, uninstall, doctor, status, hud, supervision, resume | WIRED | CLI tests | |
| mission | WIRED | CLI tests with a scripted engine | |
| wiki, session, legacy, catalog, git-master, notifications, code-intel, workstreams | WIRED | CLI tests | `notifications` sends only with `--send`; no provider was contacted |
| ask | WIRED | CLI tests | Policy check only; it does not run the advisor |
| MCP server | CORE | Contract tests | Off by default and not part of the plugin |
| autoresearch, best-practice-research, analyze, ai-slop-cleaner, design, visual-ralph, performance-goal, skill | CORE | Unit tests | No `dk` command calls these engines |
| SDK backend, native `Task` lane, `SubagentStop` | CORE | Contract tests | Blocked by T003 and T004 |

## Not proven

- `LIVE` applies to the main path of a command group. `interview revisit` and `cap`, `ralplan review` by a user, `goal block` and `fail`, and a successful `run resume` are covered by scripted tests only.
- macOS, and the hosted GitHub Actions matrix for the current code.
- Live runs on Linux.
- Large repositories, long runs and cost. The live fixtures have a handful of files.
