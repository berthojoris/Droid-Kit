---
name: dk-ultragoal-workflow
description: Execute an approved goal DAG with evidence-bound checkpoints and strict final gates.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Write
  - Edit
  - Execute
---

# DroidKit Ultragoal

Use DroidKit-owned `.dk/goals/` ledgers and immutable revisions. Require fresh pass evidence per task and strict final gates (cleanup, post-clean verification, independent code/architecture review) before closing a goal.

Arguments: $ARGUMENTS
