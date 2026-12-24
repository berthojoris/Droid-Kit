# T024 — Plan evidence

Status: verified. Owner: leader. Dependency: T023.

## Acceptance

| Criterion | Result | Evidence |
| --- | --- | --- |
| Direct, interview-backed and review plans are distinct | Pass | `direct` has no source; `interview` requires a frozen interview; `review` sets `reviewRequired` and may carry an interview |
| Plan records revision and hash | Pass | Revision 0 and draft status are persisted; `plan.md` SHA-256 is recorded and rechecked on load |
| Required plan sections are present | Pass | Renderer includes summary, affected paths, dependency order, criteria with evidence kind, failure/rollback, risks, complexity, non-goals and assumptions |
| Invalid criteria are rejected | Pass | Empty, duplicated, copied verification, absolute path, duplicate path, empty/duplicate dependency, empty risk, missing mitigation, blank rollback, invalid source mode and invalid clock all raise `invalid-input` |
| A standalone plan ends with no edits | Pass | Sentinel source stayed byte-identical; only `.omd/plans/<planId>/plan.json` and `plan.md` were written |
| Interview source cannot drift | Pass | Save rejects a missing, foreign, tampered or digest-mismatched source spec |
| Store resists redirection | Pass | A `.omd` or plan-directory junction is rejected before any outside write |
| Markdown and record stay consistent | Pass | `load` invalidates a tampered Markdown file; `save` rejects Markdown that does not match the recorded digest |

## Behavior

- `createPlan` is pure. It validates a strict draft, renders deterministic Markdown, computes revision 0 and the digest, and returns the record without touching the filesystem.
- Direct plans have no interview source. Interview plans require a complete source; review plans require independent review but may start from a direct draft or a frozen interview.
- The record keeps `sourceInterview` with the interview id, parent session id and spec digest. Saving a sourced plan reloads the interview through the store, requires a complete spec with the exact path and digest, and re-hashes the spec bytes.
- Markdown is written before the record. A failed Markdown write leaves the previous record untouched; a failed record write leaves only an orphan Markdown that a retry replaces atomically.
- All plan paths are project-relative and validated with per-segment `lstat` plus real-path containment. Symlink and junction redirection is rejected.
- Plans are review artifacts only. The engine never executes a plan, never writes a source file and never sets status to approved.

## Artifacts

| File | SHA-256 |
| --- | --- |
| `sample-plan.md` | `15d571be2ed14ad58d75fedb046cd5115a41bac49d2e79af881b2c40187479d8` |
| `integrity.txt` | `9c4b9576379c15028fe3e94085ae88595d480b04a0c46614843d3ce1088e1af8` |
| rendered plan bytes | `15d571be2ed14ad58d75fedb046cd5115a41bac49d2e79af881b2c40187479d8` |
| stored `plan.json` | `458712dedf63a83a05acdd8e2409c75a2976d77c562df16f6ff4d2252193f261` |
| source sentinel | `5d8f65d2774e206bc9f7a7a4ad39ca2dc563b5c31e46ab57ef4874961237ce29` |

`sample-plan.md` is the rendered review plan. It does not embed its own digest, so the recorded hash is computed over the exact bytes listed above. `integrity.txt` records the plan id, revision, mode, source interview digest, source spec digest, stored file list and the unchanged sentinel.

## Gates

Run on Windows 11 with Node 24.19.0, pnpm 11.24.0 and Droid 1.41.0:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0, 50 files / 555 tests
pnpm build          exit 0, 28 plugin files, no drift
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

The planning suite is `packages/core/test/planning/planning.test.ts` with 7 tests.

## Limitations

- Core API only. The `/omd-plan` skill and `omd plan` CLI wiring remain T046. No model-authored plan is produced yet.
- A review plan records that independent review is required. Review receipts, revision advancement and stale-receipt rejection are T025.
- "Testable" is enforced structurally through a non-empty verification and an evidence kind. No evaluator proves that a natural-language verification is sufficient.
- `runId` is required because the domain plan binds to a run; run creation and resumption are T029. A caller without a run cannot create a plan yet.
- Only Windows 11 executed. Linux and macOS remain unverified.
