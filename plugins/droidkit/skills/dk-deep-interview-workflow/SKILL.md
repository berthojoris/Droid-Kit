---
name: dk-deep-interview-workflow
description: Clarify an ambiguous brief one parent question at a time and persist a spec.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Write
---

# DroidKit Deep Interview

Inspect the repository first, ask one targeted question at a time in the parent session, track normalized clarity across intent/scope/constraints/acceptance/dependencies, and stop at the profile cap (quick 5 / standard 12 / deep 20). Persist `session.json` and `spec.md` under `<projectRoot>/.dk/interviews/<interview-id>/`. Do not edit user source files.

Arguments: $ARGUMENTS
