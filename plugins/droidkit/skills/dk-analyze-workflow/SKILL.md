---
name: dk-analyze-workflow
description: Produce ranked read-only repository analysis distinguishing evidence, inference and unknowns.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
---

# DroidKit Analyze

Rank findings from 1, cite exact repository paths and line ranges for evidence, label inferences and open unknowns explicitly, persist analysis reports under `<projectRoot>/.dk/analysis/<analysis-id>/`, and leave the working tree untouched.

Arguments: $ARGUMENTS
