---
name: dk-team-workflow
description: Coordinate bounded parallel workers with isolated Git worktrees and leader integration.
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

# DroidKit Team

Default 3 workers (max 8). Enforce disjoint write scopes, pinned base commits, lease fencing and serialized integration under `<projectRoot>/.dk/worktrees/<worktree-id>/`. Note: live multi-worker SDK/Task lanes remain gated on T003/T004/T032.

Arguments: $ARGUMENTS
