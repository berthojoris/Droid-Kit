---
name: dk-cancel-workflow
description: Record durable stop intent and halt bounded DroidKit continuation without killing unrelated processes.
user-invocable: true
allowed-tools:
  - Read
  - Execute
---

# DroidKit Cancel

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Stop a run for good.

1. Find the id with `dk status --json` if the user did not give one. If several runs exist, ask.
2. Run `dk cancel <runId> --reason "<reason>"`. Workers of the run stop, and the Stop hook no longer
   continues any session bound to it.
3. Tell the user that a cancelled run cannot be resumed. Its branch and worktree stay; remove them
   only when the user asks.

Arguments: $ARGUMENTS
