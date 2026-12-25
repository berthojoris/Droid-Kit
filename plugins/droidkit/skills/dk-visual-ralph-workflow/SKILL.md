---
name: dk-visual-ralph-workflow
description: Evaluate UI changes against an approved visual reference with reproducible viewport, pixel diff, semantic layout and accessibility checks.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Execute
  - Create
  - Edit
---

# DroidKit Visual Ralph

Use Visual Ralph only after the user approves the reference asset, viewport, dynamic masks and
interaction states. Do not clone proprietary interfaces without explicit permission.

## Contract

1. Record reference consent (owner, source kind, SHA-256, viewport, approver and timestamp).
2. Calibrate the pixel-diff threshold across at least two repeated runs on the same baseline.
3. Justify every masked dynamic region; masks must fit inside the viewport.
4. Capture candidate screenshot, diff artifact and commit SHA.
5. Run semantic layout, interaction and accessibility checks (keyboard, contrast, reflow).
6. Stop at the iteration cap (default max 5) and report `pass`, `fail` or `blocked`.

Pixel similarity alone is never sufficient when semantic or accessibility checks are missing or
failing.

Task: $ARGUMENTS
