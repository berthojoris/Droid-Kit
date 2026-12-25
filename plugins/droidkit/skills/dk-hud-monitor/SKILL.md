---
name: dk-hud-monitor
description: Display a read-only status summary of the current DroidKit run, phase, workers, freshness and blockers.
user-invocable: true
allowed-tools:
  - Read
  - Execute
---

# DroidKit HUD

The HUD is strictly read-only and never mutates locks, tasks or source files.
Presets: `minimal`, `focused`, `full`.
Run `node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs" hud --preset <preset>` and show its output. Without a run it says so;
do not describe a run it does not report.

Arguments: $ARGUMENTS
