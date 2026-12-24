# M3 — Planning gate evidence

Status: passed for the planned M3 scope on Windows 11. The milestone does not claim live model orchestration or full parity.

## Scope

M3 covers Deep Interview, Plan, Ralplan, best-practice research, read-only analysis and planning conformance. The gate requirement is that planning never changes user source and that independent review evidence is durable and validated.

## Tasks

| Task | Capability | Evidence | Result |
| --- | --- | --- | --- |
| T023 | Deep Interview question loop, profiles, ambiguity scoring, pause/resume and spec artifact | `docs/evidence/T023/` | Verified; 11 tests |
| T024 | Direct, interview and review plans with paths, testable criteria, rollback and risks | `docs/evidence/T024/` | Verified; 8 tests after T028 load hardening |
| T025 | Sequential Architect/Critic review, revisions, stale-receipt rejection and interactive/advisory/deliberate modes | `docs/evidence/T025/` | Verified; 11 tests |
| T026 | Bounded official/upstream research with resolved citations, freshness and a non-authorizing handoff | `docs/evidence/T026/` | Verified; 9 tests |
| T027 | Read-only ranked analysis with file/line evidence and labelled inference | `docs/evidence/T027/` | Verified; 8 tests |
| T028 | End-to-end plan card, branch policy, approval gate and CLI tests | `docs/evidence/T028/` | Verified; 9 conformance tests and 3 CLI tests |

Across the evidence records, planning writes only `.omd` artifacts, sentinels stayed byte-identical, path traversal/symlink/junction cases fail closed, stale review receipts are rejected, and a missing approval blocks authorization. T028 confirms the CLI cannot print an approved gate when review is missing and exits `3` under `--require-approved`.

## Gate run

The final M3 validation ran on Windows 11 with Node 24.19.0, pnpm 11.24.0, TypeScript 5.9.3, Vitest 5.1.2 and Droid 1.41.0:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0, 55 files / 596 tests
pnpm build          exit 0, 28 plugin files, no drift
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

## Boundaries and limitations

- No live model turn was run for planning. The core validates, persists and renders caller-supplied plan, review and research state; `/omd-deep-interview`, `/omd-plan`, `/omd-ralplan`, `/omd-best-practice-research` and `/omd-analyze` model turns remain T046.
- `omd plan card` is the only implemented CLI slice. It is read-only and does not create a branch or worktree. Branch policy is declarative until T030.
- Receipts, snapshots and cards are local lifecycle evidence, not host-issued permissions. Host permission and autonomy controls remain authoritative.
- Ralplan has no cross-process write lock; a crash can leave an orphan receipt or partial revision that loading rejects rather than repairs.
- Research does not fetch URLs; source content hashes and classification are caller evidence.
- Analysis verifies cited lines but not a whole-file digest or semantic causality. Causal status is not modelled.
- M3 was executed only on Windows 11. Linux and macOS remain unverified.
- The milestone is not evidence of full Oh My Codex parity. Later milestones and the release gate in `docs/RELEASE.md` remain open.
