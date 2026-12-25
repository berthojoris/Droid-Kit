---
name: dk-git-master-workflow
description: Provide read-only Git advice, scoped local commits and explicit approval gating for history rewrites or remote pushes.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Execute
---

# DroidKit Git Master

Preserve unowned dirty work at all times. Never run automatic stash, reset, clean, rebase, amend
or push without explicit user authorization.

- Read-only advice (`status`, `diff`, `log`) runs safely without mutation.
- Local commits must list exact owned files and exclude unowned dirty files.
- History rewrites and remote pushes always require explicit user approval.

Task: $ARGUMENTS
