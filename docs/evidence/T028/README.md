# T028 — Planning conformance evidence

Status: verified. Owner: leader. Dependencies: T023, T025, T026.

## Acceptance

| Criterion | Result | Evidence |
| --- | --- | --- |
| End-to-end plan card review | Pass | The approved sample composes a real persisted plan, a deliberate Ralplan session and a research artifact into one deterministic Markdown/JSON card |
| Independent plan receipts are validated | Pass | The card carries the architect and critic receipt hashes from the current iteration; the interactive conformance test carries both user gates; the card parser refuses approval without architect and critic approvals and, for interactive mode, a final user approval |
| Missing approval blocks | Pass | A review plan without a Ralplan session is `missing`; `authorizePlanExecution` raises `approval-missing`; `omd plan card --require-approved` exits `3` with `independent review is missing` |
| Pending and advisory reviews cannot pass | Pass | An architect-only session is `pending`; an advisory session ends `advisory`; both keep the gate closed and never emit an execution authorization |
| Branch policy protects the base | Pass | The execution branch must use `omd/`, differ from the base branch and avoid protected branches; the card always requires a worktree and denies push |
| CLI behavior is tested | Pass | `packages/cli/test/plan-card.test.ts` exercises blocked JSON, exit `3`, approved JSON, unsafe branch exit `2`, malformed input and help |
| Research is evidence, not authority | Pass | A stale-source research artifact attaches to the approved card with a warning; a `plan` handoff on a Ralplan plan raises `research-mismatch`; research never sets a gate field |
| Tampering is rejected | Pass | A changed card title breaks the digest; a changed approval gate breaks the review-state and blocker invariants; a plan/session mismatch raises `state-invalid` |
| Planning stays read-only | Pass | The source sentinel is byte-identical, `sourceEdits=none`, and the command creates only planning state under the test project |
| Source interview freshness | Pass | `NodePlanStore.loadDocument` now re-verifies a bound interview spec; a changed spec makes the plan fail `source-invalid` on reload |

## Behavior

- `NodePlanCardStore.build` loads the exact plan document, an optional Ralplan session and an optional research artifact through the existing validated stores. It does not read private host files or call Droid.
- `buildPlanCard` binds the plan id, run id, revision and digest; validates the Ralplan session against the plan; derives the review state from the session; copies current receipts with role, verdict, reviewer and receipt hash; validates the branch policy; and computes `cardSha256` over canonical JSON.
- `parsePlanCard` re-verifies the digest, the approval/blocker relationship, the review-state relationship, role uniqueness and the required approvals. `authorizePlanExecution` only returns a branch authorization when that gate is open.
- `renderPlanCard` produces a deterministic review surface with the plan summary, scope, testable criteria, risks, receipt hashes, research warnings, branch policy and gate blockers.
- `omd plan card` is a read-only CLI command. It prints Markdown by default or JSON with `--json`; `--require-approved` turns a closed gate into exit `3`. It never creates a branch, worktree, commit or source edit.
- A direct or interview plan without a voluntary Ralplan session is `not-required`; a review-mode plan without a session is `missing`. This preserves the T024 modes while making independent review mandatory where the plan declares it.

## Artifacts

| File | SHA-256 |
| --- | --- |
| `flow.txt` | `1904d4bddc037fcb2cf06838a491fe3153f5410e224e932267907fe0d81160b5` |
| `sample-card.md` | `50b1049ee1a974482a2c9a88c51313d9e3f9f29f352043ecb1f22da21a923900` |
| `sample-card.json` | `6716116e5c9b480fd21a2c3435a2b9ca6426a354ec916a940f31b875e5689965` |

`flow.txt` records plan digest `3b4c9e3434aa61ed8ecec8b68c01c771a90dcf614fa7c6b65fa0dcc8033c8182`, card digest `0691f8823618ddc9a8fd8d780a635cb49461a4b4c5daf4d842c5f815e2f6f383`, both review receipt hashes, execution branch `omd/p-88888888-8888-4888-8888-888888888888`, the missing-approval exit `3`, the approved CLIs exit `0`, the sentinel digest and `sourceEdits=none`.

## Gates

Run on Windows 11 with Node 24.19.0, pnpm 11.24.0 and Droid 1.41.0:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0, 55 files / 596 tests
pnpm build          exit 0, 28 plugin files, no drift
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

The conformance suite is `packages/core/test/conformance/conformance.test.ts` with 9 tests. The CLI suite is `packages/cli/test/plan-card.test.ts` with 3 tests. The planning suite grew to 8 tests to cover source-interview freshness on reload.

## Limitations

- The branch policy is declarative. It does not discover the repository, verify that the base branch exists, create a worktree or commit; T030 owns the Git worktree implementation and must enforce the same policy at the actual execution boundary.
- The card and its digest are local lifecycle evidence, not a host-issued permission or a security capability. A local actor can mint a card; the approval gate is only as strong as the validated Ralplan store and the host's own permission controls.
- The card records review lifecycle and findings. It does not judge whether the plan is technically correct or whether a reviewer's prose is adequate.
- `omd plan card` is the narrow read-only slice needed for T028. The wider operator CLI, including status, resume and cancel, remains T046.
- No interactive question UI is added. Interactive Ralplan approvals still come from the Ralplan review inputs and are surfaced in the card.
- Only Windows 11 was executed. Linux and macOS remain unverified.
