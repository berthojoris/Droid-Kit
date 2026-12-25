---
name: dk-team-workflow
description: Coordinate bounded parallel workers with isolated Git worktrees and leader integration.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Execute
---

# DroidKit Team

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Run the open tasks of a goal with parallel Droid workers.

1. You need a goal from `dk-ultragoal` step 2. Look at it with `dk goal show --run <runId>`. Parallel
   work only helps when tasks do not depend on each other and have separate `writePaths`.
2. Tell the user that each task is a separate Droid session that spends credits, and get their
   agreement on the number of workers.
3. Run `dk team run --run <runId> --workers <1-8>` with a long command timeout. Each worker edits its
   own worktree; the runtime commits, checks and integrates one task at a time, and rolls back a
   task that breaks the checks. When all tasks pass, it runs the same final gates as `goal close`.
4. On exit code 3, read `tasks` and the error. Running the command again retries failed tasks until
   their attempts run out. Do not edit the worktree while it runs.
5. To stop: `dk cancel <runId>`. The workers end and the run stays stopped.

Arguments: $ARGUMENTS
