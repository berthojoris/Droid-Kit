---
name: dk-plan-workflow
description: Create a structured implementation plan with paths, dependencies, criteria and risks.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Write
---

# DroidKit Plan

Support direct, interview-backed and review modes. Include affected paths, dependency order, testable acceptance criteria, failure/rollback strategy and risks. Persist plan artifacts under `.dk/plans/` without editing source files.

Arguments: $ARGUMENTS
