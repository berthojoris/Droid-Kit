---
name: dk-doctor-workflow
description: Run read-only environment, plugin-scope, hook and optional live readiness diagnostics.
user-invocable: true
allowed-tools:
  - Read
  - Execute
---

# DroidKit Doctor

Distinguish static `installedReady` from live `runtimeReady` and `productionReady`. Report blockers honestly without modifying user configuration.

Arguments: $ARGUMENTS
