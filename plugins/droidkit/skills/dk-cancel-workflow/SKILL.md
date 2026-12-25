---
name: dk-cancel-workflow
description: Record durable stop intent and halt bounded DroidKit continuation without killing unrelated processes.
user-invocable: true
allowed-tools:
  - Read
  - Execute
---

# DroidKit Cancel

Write durable stop intent through `dk cancel <run-id>`, prevent Stop hook relaunch and report owned worker settlement honestly.

Arguments: $ARGUMENTS
