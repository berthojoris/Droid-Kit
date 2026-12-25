---
name: dk-ai-slop-cleaner-workflow
description: Apply bounded, regression-gated cleanup to scoped changed files only.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Edit
  - Execute
---

# DroidKit AI Slop Cleaner

Establish baseline validator evidence first, apply at most 4 scoped passes, verify diff containment after each pass and roll back regressions or net-zero changes.

Arguments: $ARGUMENTS
