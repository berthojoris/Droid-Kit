---
name: dk-code-review-workflow
description: Run independent read-only code and architecture review bound to an exact diff SHA.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
---

# DroidKit Code Review

Keep reviewers independent of the author and of each other. Bind both lanes to the exact before/after diff snapshots. Draft PR summaries locally; never publish without explicit authorization.

Arguments: $ARGUMENTS
