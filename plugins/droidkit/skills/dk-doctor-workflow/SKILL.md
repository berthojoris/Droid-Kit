---
name: dk-doctor-workflow
description: Run read-only environment, plugin-scope, hook and optional live readiness diagnostics.
user-invocable: true
allowed-tools:
  - Read
  - Execute
---

# DroidKit Doctor

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Check whether DroidKit can work here. This changes nothing.

1. Run `dk doctor --json`. It checks Node, Git, the Droid CLI, the plugin scope and the hooks.
2. For each failed check, report its message and the fix. Do not apply a fix without permission.
3. `dk doctor --live` also spends one model turn to prove that a Droid session starts. Offer it; do not
   run it unasked.

Arguments: $ARGUMENTS
