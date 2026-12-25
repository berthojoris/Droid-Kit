---
name: dk-autopilot-workflow
description: Orchestrate Deep Interview -> Ralplan -> Ultragoal -> QA with bounded replans.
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

# DroidKit Autopilot

Maintain parent ownership across interview, plan, execute and QA phases. Replan within bounded limits when evidence invalidates the plan. Never bypass mandatory stages or run external releases automatically.

Arguments: $ARGUMENTS
