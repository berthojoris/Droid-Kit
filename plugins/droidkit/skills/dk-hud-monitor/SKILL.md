---
name: dk-hud-monitor
description: Display a read-only status summary of the current DroidKit run, phase, workers, freshness and blockers.
user-invocable: true
allowed-tools:
  - Read
---

# DroidKit HUD

The HUD is strictly read-only and never mutates locks, tasks or source files.
Presets: `minimal`, `focused`, `full`.
Prefer `dk hud` or `dk status --json` for authoritative state.

Arguments: $ARGUMENTS
