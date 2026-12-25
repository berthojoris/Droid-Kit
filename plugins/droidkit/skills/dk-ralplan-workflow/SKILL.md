---
name: dk-ralplan-workflow
description: Run sequential Planner, Architect and Critic review bound to exact plan bytes.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
---

# DroidKit Ralplan

Execute independent sequential Planner -> Architect -> Critic reviews. Persist review state and exact plan snapshots under `<projectRoot>/.dk/plans/<plan-id>/ralplan/`. Reject stale receipts when plan bytes change. Advisory mode ends in `planned` with no execution authorization; interactive mode requires user gates.

Arguments: $ARGUMENTS
