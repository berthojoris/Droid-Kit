# Plan Review Card: Review the planning card before execution

- Plan ID: `p-88888888-8888-4888-8888-888888888888`
- Run ID: `99999999-9999-4999-8999-999999999999`
- Revision: 0
- Plan SHA-256: `3b4c9e3434aa61ed8ecec8b68c01c771a90dcf614fa7c6b65fa0dcc8033c8182`
- Mode: review
- Status: draft
- Review required: yes
- Review state: approved
- Gate: pass

## Summary

Compose a read-only card from the plan, independent receipts and research evidence.

## Scope

- `packages/core/src/conformance`: Add the plan card and branch gate.
- `packages/cli/src/plan-card.ts`: Add the read-only CLI command.

## Dependency order

1. plan
2. architect
3. critic
4. branch policy

## Acceptance criteria

1. A missing independent review blocks execution.
   - Verify (test): Run the planning conformance suite
2. The execution branch is separate from the base branch.
   - Verify (artifact): Inspect the card branch policy

## Risks

- A stale receipt is shown as approved.
  - Mitigation: Reload the full session and bind every receipt to the plan digest.

## Failure and rollback

A failed card leaves the plan, review receipts and source unchanged.

## Independent review

### architect
- Verdict: approve
- Reviewer: architect-evidence
- Reviewer session: `sess-architect-evidence`
- Receipt SHA-256: `8f1d0b9c9616847431849bd28ad1870c65ef43dfb2eef14262681e9fdc253d13`
- Reviewed: 2026-05-01T00:00:02.000Z
- Findings: none

### critic
- Verdict: approve
- Reviewer: critic-evidence
- Reviewer session: `sess-critic-evidence`
- Receipt SHA-256: `bf6bd606e3e90fc699e9e45b9c53902e1f600eb86d99dc4ae268970731095e2f`
- Reviewed: 2026-05-01T00:00:02.000Z
- Findings: none

## Research evidence

- Research ID: `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`
- Handoff target: ralplan
- Evidence SHA-256: `fed56fa4a382153740a4eedc26528737ed5b88ed87d051975684c26a5574c8d9`
- Stale sources: src-factory-spec-mode
- Undated sources: none
- Research is evidence only; it does not authorize execution.

## Branch policy

- Base branch: `main`
- Execution branch: `omd/p-88888888-8888-4888-8888-888888888888`
- Worktree required: yes
- Push allowed: no

## Gate

- Execution authorized (lifecycle evidence): yes
- Blockers: none
- Warning: Research evidence includes stale sources.
- This card is lifecycle evidence, not a host permission or security capability.
- It never edits source, creates a worktree, pushes, or bypasses Droid approval.
