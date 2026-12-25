---
name: dk-ralplan-workflow
description: Run sequential Planner, Architect and Critic review bound to exact plan bytes.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Execute
---

# DroidKit Ralplan

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Get a plan reviewed by an architect and a critic before anyone executes it.

1. Without a plan, create one first: follow the `dk-plan-workflow` steps and keep its `planId`.
2. Run `dk ralplan start --plan <planId>`. Modes: `interactive` (default, the user decides twice),
   `deliberate` (no user gate, deeper reviews), `advisory` (never authorizes execution).
3. In `draft-review`, show the user the plan and ask for their decision. Record exactly what they
   said: `dk ralplan review --plan <planId> --verdict approve|reject [--finding "<reason>"]`.
   Never record an approval the user did not give.
4. Run `dk ralplan run --plan <planId>`. It starts the architect and then the critic as separate
   read-only Droid sessions, which spends model credits and can take minutes.
5. In `revision-required`, fix every finding in the plan JSON and run
   `dk ralplan revise --plan <planId> --input <file>`; then repeat from step 3. After five rounds the
   review blocks: tell the user instead of trying again.
6. In `awaiting-final`, ask the user for final approval and record it as in step 3.
7. `approved` means the plan may be executed with `dk-ultragoal`.

Arguments: $ARGUMENTS
