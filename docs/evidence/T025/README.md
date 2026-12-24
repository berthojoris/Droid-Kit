# T025 — Ralplan evidence

Status: verified. Owner: leader. Dependency: T013, T017, T024.

## Acceptance

| Criterion | Result | Evidence |
| --- | --- | --- |
| Planner, Architect and Critic run sequentially | Pass | `architect-review` accepts only the architect, `critic-review` only the critic; an out-of-order role raises `invalid-transition`. The advisory flow records `architect-review -> critic-review -> planned` |
| Reviewer roles use distinct identities | Pass | A planner/architect/critic identity overlap raises `self-approval`; an unexpected role reviewer raises `reviewer-mismatch`; user gates reject configured planner/architect/critic identities |
| A critic rejection forces a revision | Pass | `critic` reject leaves `revision-required` with no handoff; `revise` writes iteration 2 and advances the same plan to revision 1; review is allowed again only after the new snapshot exists |
| Stale receipts are rejected | Pass | A receipt bound to revision 0 is rejected with `stale-receipt` after revision 1; `advisory-flow.txt` records the rejection in both the pre-revision and post-revision paths |
| Advisory mode never executes | Pass | The final advisory session is `planned`, `executionAuthorized` is false and the handoff is absent; `files` shows only session, snapshots and receipts |
| Interactive mode has user draft and final gates | Pass | `interactive-flow.txt` records `draft-review -> architect-review -> awaiting-final -> approved`, with the user receipt carried in the handoff |
| A blocked review stops at its role | Pass | Architect and critic `blocked` verdicts produce `blocked` with the matching `blockedReason`; review after a block is refused |
| A reject at the cap blocks without a handoff | Pass | With `maxIterations: 1`, a reject becomes `blocked` with `iteration-cap`, no handoff, and `revise` raises `invalid-transition` |
| Deliberate review is expanded | Pass | Deliberate architect and critic receipts without all three pre-mortem entries and a test matrix fail input validation; the test suite covers the missing-review case |
| Receipts bind exact plan bytes | Pass | Each receipt records plan id, revision, SHA-256, iteration, role, reviewer, author and its canonical-body hash; `sample-review.json` is the final critic receipt |
| Session, snapshot and receipt tampering is detected | Pass | A changed receipt, a changed snapshot Markdown, a missing interactive draft approval and a removed root-plan change all load as `state-invalid` or `stale-receipt` |
| No source edits | Pass | The source sentinel stayed byte-identical and only `.omd/plans/<planId>/ralplan/` files were created |
| Directory redirection is rejected | Pass | A `ralplan` junction outside the project is rejected before any outside write |

## Behavior

- `createRalplan` is pure. It validates the embedded plan bytes, the start input and the distinct reviewer identities, then builds iteration 1. The store writes the exact Markdown snapshot and record before the session.
- `recordRalplanReview` validates the receipt against the current iteration, checks the role and verdict order, requires a finding for every non-approving verdict, and enforces expanded review fields in deliberate mode. A planner cannot review its own draft, and architect/critic identities must differ.
- `reviseRalplan` accepts only `revision-required`, requires the same plan id, run id and path with revision + 1, and starts a fresh draft-review or architect-review iteration without deleting prior evidence.
- The final handoff contains the plan revision, exact digest and the architect, critic and optional user receipt ids. It is lifecycle evidence that the review gates passed, not a permission grant or an execution authorization from Droid.
- `NodeRalplanStore.load` verifies session semantics, root plan freshness, every snapshot record and Markdown digest, and every stored receipt hash. Receipts are created exclusively before the session is rewritten; a session write failure leaves an orphan receipt rather than a receipt-less approval.
- The store is single-writer by design. There is no cross-process lock around session writes, so two reviewers must not call `recordReview` concurrently for the same plan.

## Artifacts

| File | SHA-256 |
| --- | --- |
| `advisory-flow.txt` | `380272dd6a77352baf11fef6a8e1adcb19771d109a47dc3b0ad23e1d7b57efd6` |
| `interactive-flow.txt` | `033a70ce9bee24a46a01ccda7e477181c6093b74d062a87de3ce672f8b21a816` |
| `sample-review.json` | `f0430c43126d2612e4d759293652ec4b2ae2d49b794713d408fd84260b48c2e8` |

`advisory-flow.txt` records plan revision 0 hash `879de4d264556dee35f02a450241c47ac26ca210867deda934f93187ed436010`, revision 1 hash `0f79e1fc46e76735618631b676828cd99596a99e4be0a863999f8203ac307c3f`, the receipt ids, the final critic receipt hash and the unchanged source sentinel. `sample-review.json` is the exact final critic receipt with its own canonical-body hash.

## Gates

Run on Windows 11 with Node 24.19.0, pnpm 11.24.0 and Droid 1.41.0:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0, 51 files / 566 tests
pnpm build          exit 0, 28 plugin files, no drift
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

The Ralplan suite is `packages/core/test/ralplan/ralplan.test.ts` with 11 tests.

## Limitations

- Core API only. `/omd-ralplan`, model-driven planner/architect/critic turns and `omd` wiring remain T046; T028 owns end-to-end plan-card review.
- No cross-process write lock. `recordReview` assumes one writer per plan. A crash between receipt creation and session replacement leaves an orphan receipt and requires an explicit recovery path.
- `revise` writes the new snapshot, then the root plan, then the session. A crash between those writes leaves a partial revision that `load` reports as invalid rather than repairing automatically.
- The handoff proves the review lifecycle, not host permission. Execution still has to pass the run, policy and native permission gates.
- Plan quality is limited to structural acceptance criteria and reviewer findings. No automated evaluator proves that the plan is technically correct.
- Only Windows 11 executed. Linux and macOS remain unverified.
