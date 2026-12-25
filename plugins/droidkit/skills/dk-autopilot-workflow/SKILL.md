---
name: dk-autopilot-workflow
description: Orchestrate Deep Interview -> Ralplan -> Ultragoal -> QA with bounded replans.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Execute
---

# DroidKit Autopilot

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Take a clarified request through plan, review, execution and QA without further questions.

1. Do the interview first with the `dk-deep-interview-workflow` steps. Autopilot never invents the
   user's answers.
2. Agree with the user on the check commands, for example `{"final":[["node","--run","test"]]}`, and
   write them to a file. The planner cannot choose commands itself.
3. Tell the user what will happen: a planner, two plan reviewers, one worker per task and two code
   reviewers run as separate Droid sessions and spend credits. Wait for their agreement.
4. The project must have no uncommitted or untracked files. If it has,
   show them to the user and wait. Never commit, stash, move, ignore or delete them yourself. Then run
   `dk autopilot run --run <runId> --interview <id> --checks <file> [--workers <n>]` with a long
   command timeout.
5. Exit code 0 means every phase passed; report the branch. On exit code 3 report the blocker. After
   an interruption the same command continues where it stopped.
6. Never merge, push or release the result unless the user asks.

Arguments: $ARGUMENTS
