# Delivery plan
Use milestone gates, not guessed calendar dates. Scope covers all active catalog entries plus operator surfaces. Initial release may be alpha; full parity release only after all required gates. Each milestone depends on prior gate; independent implementation lanes can run in parallel once interfaces are fixed.

| Milestone | Tasks | Deliverable | Exit gate |
|---|---|---|---|
| M0 Discovery & baseline | T001–T005 | pinned versions, source inventory, POC plugin/SDK/hooks | real smoke authorized, API contract and license decisions |
| M1 Foundation | T006–T014 | monorepo core, manifest, config, state and policy | unit/property tests, reproduce crash and lock fences |
| M2 Native integration | T015–T022 | SDK/exec adapter, hook bridge, scope/setup, roles, diagnostics | clean plugin install and known native capability smoke |
| M3 Planning | T023–T028 | interview/plan/ralplan/research/analyze | planning never changes user source; independent review evidence |
| M4 Durable execution | T029–T036 | goal/DAG, team, worker protocol, autopilot, cancellation | mock and authorized live end-to-end two-worker proof |
| M5 Quality and domain | T037–T045 | ultraqa, review, visual/design, performance, research, git, advisor | explicit evaluator, independent review, reproducible artifact |
| M6 Operator parity | T046–T055 | state CLI, HUD, analytics, mission queue, wiki, notifications, MCP/tools | observable truthful reports, tests for partial metrics and privacy |
| M7 Compatibility & release | T056–T065 | legacy, optional workstreams, Windows hardening, CI packaging, docs | all required tasks pass, signed-off gaps, package install smoke |
| v1 parity | T066 | re-baseline coverage and final acceptance | no untracked catalog/surface; no claim of exact Codex-only behavior |

## Sequencing
M0 cannot be skipped. Establish core interfaces in M1; after that adapter and planning card drafts can be parallel but merge in dependency order. M4 requires state lock, role routing, scope enforcement and cancellation first. Read-only QA scenarios can be designed during M3. M6 analytics relies on journal schema. M7 tests every supported OS. Optional Workstreams/remote adapters behind capability flags; cannot block core local release but cannot be labelled implemented until proven.

## Branch/ownership strategy
One branch per task or coherent task group (omd/Tnnn-short). Leader assigns paths before spawn; if concurrent writer overlap, serialize. Review diffs before integration; tests at worker and leader. No direct push to main. Commit local only as scoped; publishing requires separate authorization. Use feature flags for untested capabilities and disable by default. No code generated from docs until T001 validates API names.

## Go/no-go
- Alpha: M0–M4 gates, installable native plugin with safe core; incomplete parity clearly named.
- Beta: M5–M6 plus OS smoke; no unbounded loops, safe uninstall, documented gaps.
- v1: M7+T066 full behavior parity ledger; every active/alias/internal row mapped to test proof or approved equivalent; legacy migration classified; platform-specific exceptions disclosed; no open critical security/data-loss issues.
- If real SDK auth/plan/org limitations block proof, preserve docs and mocks, mark beta/experimental, don't claim production.
