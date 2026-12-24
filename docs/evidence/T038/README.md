# T038 — Independent code review

Status: **VERIFIED for the core review contract.** The `/omd-code-review` CLI, live model lanes and any Git host publication remain T046 work. This evidence does not claim a live reviewer, a published pull request, or Linux/macOS execution.

## Scope

- `packages/core/src/ports/review.ts`: review source and lane ports plus lane/request schemas.
- `packages/core/src/review/`: strict request/result schemas, the `CodeReview` engine, typed boundary errors and exports.
- `packages/core/src/ports/index.ts` and `packages/core/src/index.ts`: public exports.
- Tests: `packages/core/test/review/review.test.ts`.

## Contract

1. A request names one commit range (`base`, `result`), an author identity and optional pull-request text. The core never edits, merges, publishes or pushes.
2. `ReviewSourcePort` is snapshot twice, before and after the lanes. The second snapshot must match the first on base, result, SHA-256, changed-file count and the full file list; any difference is `source-changed`. A first snapshot that does not match the requested range is `source-unavailable`.
3. The code and architecture lanes run concurrently. Each receives a structured clone of the source and author, so lane mutation cannot rewrite what the engine validates or persists. The lane signal is the caller signal linked to a bounded deadline (default 120 seconds; 100 ms–1 hour). A caller abort is `aborted`; a deadline is `deadline-exceeded`; a rejected, missing or malformed lane is `independent-review-unavailable` or `invalid-lane`.
4. A lane result must carry the exact reviewed diff SHA-256. Every finding must cite a changed file, have a unique `rev-…` id, and remain within the finding and text bounds. Findings are rechecked against the source and deduplicated across lanes; counts and the flattened list are derived by the engine.
5. Reviewers are independent of the author and of each other by identity and, when present, session id. The persisted `reviewResultSchema` enforces all six clauses and rejects a tampered result.
6. A code lane with critical/high findings must request changes; an architecture lane with critical/high findings must block. Outcome mapping is `changes-requested` for either blocking lane, `commented` for architecture `watch` or a code comment, otherwise `approved`. Approved and commented results cannot carry critical or high findings.
7. The optional pull-request draft is local text. Marking it publish-authorized requires both `publish: true` and `authorizedBy`; the publication vocabulary has no published state and there is no publisher port. Finding text is single-line and control-character-free, Markdown-escaped for the draft, and a body over 20,000 characters is truncated on a character boundary with an explicit marker.
8. Boundary failures use `ReviewError` with a stable code; messages never echo lane text, findings or source contents. Raw adapter failures may remain as a non-serialized `cause` for diagnosis and must not be logged by callers.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Two independent lanes, read-only core | `approves only when both independent lanes are clean and bound to the exact diff`; both lane inputs are separate clones and the same signal |
| Exact reviewed diff | first test asserts both source calls are exactly `{base, result}`; `rejects an unbound lane report`, `detects a changed file list even when the digest and count are unchanged` |
| Diff change invalidates review | `invalidates the review when the diff changes between snapshots`; second snapshot differs in SHA-256 and file set |
| Source cannot be spoofed or mutated | `rejects a source that does not match the requested range`, `isolates lane inputs so a lane cannot rewrite the reviewed source or author` |
| Findings cite changed files | `rejects a finding outside the reviewed files`; result schema also checks the same property |
| Unique finding ids | `rejects duplicate finding ids across lanes`; both lane schemas reject duplicates within a lane |
| Reviewer independence | `rejects a reviewer that is the author or the other lane` covers author identity, cross-lane identity, both author-session branches and a cross-lane session collision; `rejects persisted results that violate the exported invariants` covers the artifact schema |
| Architecture block wins | `lets an architecture block override a clean code lane` |
| Architecture watch is non-approving | `downgrades a clean code lane to comment when architecture has a watch item` |
| Critical architecture finding cannot hide behind watch | `rejects a critical architecture finding that does not block` |
| Code comment is non-approving | `keeps a code comment non-approving even when architecture is clear` |
| Malformed or failed lane cannot approve | `rejects an approving lane with a critical finding`, `rejects a changes-requested lane with no findings`, `does not approve when a lane is missing or malformed`, `does not leak a lane exception and blocks approval` |
| Abort and lane failure semantics | `stops before source access when already aborted`, `stops an in-flight review without treating it as approval`, `rejects a lane aborted port failure`, `bounds a hung lane with a deadline` |
| Source failures are sanitized and typed | `reports an unavailable source without echoing its error`, `rejects an invalid source snapshot`, `rejects a source aborted port failure` |
| Optional PR draft never publishes | `returns a local pull-request draft without publishing it`; publication is `draft-only`, `draft: true`, no publisher port |
| Publication permission boundary | `requires an explicit caller grant to mark a draft publish-authorized` covers missing and inverse authorization and the authorized-not-published label |
| Untrusted body text is contained | `escapes untrusted finding text and marks a truncated draft body`; escaped Markdown, explicit truncation marker and no lone surrogate |
| Explicit body and canonical result | `keeps an explicit PR body and validates the serialized result` |
| Negative artifact invariants | `rejects persisted results that violate the exported invariants` covers timestamp order, outside path, counts, status derivation, lane binding and author session collision |
| Malformed request | `rejects malformed requests before touching a source`; zero source calls |

## Gates

- Targeted `pnpm exec vitest run packages/core/test/review`: 1 file, 31 tests passed, exit 0.
- Full `pnpm test -- --maxWorkers=4`: 67 files and 832 tests passed, 1 file with 7 opt-in cases skipped (`node-git`), exit 0.
- `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm check:plugin` and `pnpm verify:plugin`: exit 0. The generated bundle is current at 28 files and the manifest verifier accepts it.
- `pnpm build` and the full suite ran after the final review fixes; no gate was run only against an earlier snapshot.

## Independent review

Two independent read-only reviews covered the implementation and the tests. Findings fixed before verification:

- A valid request with `authorizedBy` but no `publish` escaped as a raw `ZodError` and produced a contradictory draft. The request schema now rejects that combination, the draft only carries authorization for an explicit publish request, and engine boundary parse failures are mapped to `ReviewError`.
- The result schema did not enforce the two author-session independence clauses the engine enforced. It now enforces all six identity/session clauses.
- An architecture `watch` could carry a critical finding while the review remained only `commented`. Critical/high architecture findings now require `block`, and commented results cannot carry critical/high findings.
- Lane execution had no deadline. A default 120-second, validated deadline now bounds both lanes and the snapshots; a hung lane returns `deadline-exceeded`.
- A PR body cut at 20,000 characters could split a surrogate pair and silently drop findings. Truncation now preserves code points and appends an explicit marker.
- Finding text was interpolated raw into Markdown. It is now restricted to single-line control-free text and escaped for the draft.
- Lane inputs were shared by reference. Each lane now receives its own clone, and the second snapshot compares the full file list rather than only its length.
- Tests now cover the inverse publication boundary, all six independence branches, architecture critical/watch, source file-list changes, lane and source aborted errors, the deadline, escaped/truncated drafts, exact source calls, lane isolation and negative canonical-result invariants.

Retained intentionally:

- Two findings may cite the same path and line with different ids; they can be distinct defects on one line. Ids are unique, but path/line is not an identity.
- An empty commit range is schema-valid; the caller decides whether a no-change review is meaningful.
- Findings are capped at 128 for a result and 128 per lane; a valid review cannot exceed the flattened cap.
- `ReviewError.cause` can retain the raw adapter failure. It is not included in the message or result and callers must not log it.
- The canonical result version remains a literal `1`, matching the older review-adjacent modules.

## Boundaries and limitations

- Core API only. `/omd-code-review` remains `NOT BUILT` in the parity matrix until T046 binds the CLI, a real source adapter, independent model lanes and an operator-facing draft flow.
- The source port is trusted to return the diff it claims. The core verifies the returned digest, file count and file list are stable, but cannot prove the adapter inspected every changed file or computed the digest correctly.
- Reviewer identity comes from the caller and the lane output. Independence is enforced as a schema contract; it is not cryptographic proof of who ran a review.
- The core has no publisher port and only the `draft-only` and `authorized-not-published` states. No GitHub/GitLab call, credential, branch update or merge exists here.
- A deadline bounds the core waiting. A lane that ignores the signal can keep running in its own adapter after the result is rejected.
- Only Windows 11 was executed. Linux/macOS process and path behavior remains T059.
- No live model lane, source adapter, publish, push or worktree is exercised by this evidence.
