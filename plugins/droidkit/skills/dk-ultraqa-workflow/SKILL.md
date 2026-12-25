---
name: dk-ultraqa-workflow
description: Run bounded adversarial validator cycles with cleanup and no false green.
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

# DroidKit UltraQA

Execute argv-only validators with `shell: false`. Track scenario coverage, detect flaky results, cap cycles at 5 and always run cleanup once. Only exit code 0 with bound evidence passes.

Arguments: $ARGUMENTS
