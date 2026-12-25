---
name: dk-ultraqa-workflow
description: Run bounded adversarial validator cycles with cleanup and no false green.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Execute
---

# DroidKit UltraQA

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Try to break the result of a goal with real commands.

1. You need a run with a goal whose worktree has no uncommitted changes.
2. Pick commands for the scenarios that matter: `normal`, `malformed-input`, `unicode-input`,
   `interruption`, `resume-cancel`, `stale-state`, `dirty-worktree`, `hung-command`, `flaky-test`,
   `deceptive-success`, `injection`. A scenario needs a command that really exercises it.
3. Write `{"validators":[{"flag":"tests","scenario":"normal","argv":["node","--run","test"]}],"maxCycles":3}`
   and run `dk ultraqa run --run <runId> --input <file>`. Flags: `tests`, `build`, `lint`,
   `typecheck`, `interactive`, `custom`.
4. `--repair` lets a Droid worker fix the code between cycles (this spends credits). It cannot leave
   the plan's paths.
5. Report `failures`, `flaky` and `missingScenarios` as they are. A scenario without a command was
   not tested.

Arguments: $ARGUMENTS
