# Plan: Add a durable planning artifact

Plan ID: p-66666666-6666-4666-8666-666666666666
Run ID: 77777777-7777-4777-8777-777777777777
Revision: 0
Status: draft
Mode: review
Review required: yes
Source interview: 55555555-5555-4555-8555-555555555555 (spec f07521cc1cdadbf969f1d868df3ee4602a822d571b91e0f71739754edc4df3da)

## Summary

Create a reviewable plan with exact criteria, dependencies and rollback.

## Affected paths

- packages/core/src/planning: Add the plan engine, renderer and store.
- packages/core/test/planning: Exercise the planning contract.

## Dependency order

1. plan schema
2. renderer
3. store
4. review

## Acceptance criteria

1. The plan digest matches the rendered bytes.
   - Verify (artifact): Recompute sha256 in the plan store
2. Planning writes no user source file.
   - Verify (test): Run the planning test suite

## Failure and rollback

A failed write leaves the prior plan record and markdown unchanged; the caller retries with the same digest.

## Risks

- A plan becomes stale after a scope change.
  - Mitigation: Bind review receipts to the exact plan digest.

## Estimated complexity

medium

## Non-goals

- Do not implement the independent reviewer in this task.

## Assumptions

- The parent session owns the plan.
