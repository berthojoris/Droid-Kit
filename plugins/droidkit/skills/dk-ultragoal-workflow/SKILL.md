---
name: dk-ultragoal-workflow
description: Execute an approved goal DAG with evidence-bound checkpoints and strict final gates.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Edit
  - Execute
---

# DroidKit Ultragoal

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Execute an approved plan task by task. The runtime decides what counts as done, not you.

1. You need the `planId` of an approved plan. Write the goal as JSON:
```json
{"title":"...","objective":"...",
 "tasks":[{"id":"T1","title":"...","objective":"...","dependencies":[],"writePaths":["src/x.ts"],
           "acceptanceCriteria":["..."]}],
 "checks":{"setup":[],"tasks":{},"final":[["node","--run","test"]]},
 "invariants":[{"invariant":"<a rule the design must keep>","source":"<where it comes from>"}]}
```
   Checks are argv arrays that run without a shell, and only exit code 0 passes. Use `node --run
   <script>` for package scripts. `setup` runs once in a new worktree (for example an install). A
   task without its own entry in `checks.tasks` uses `final`. Checks cannot be changed later, so
   show them to the user before you continue.
2. The project must have no uncommitted or untracked files. If it has,
   show them to the user and wait. Never commit, stash, move, ignore or delete them yourself. Then run
   `dk goal create --plan <planId> --input <file>`. It creates the branch `dk/<planId>` in its own
   worktree; keep the `worktree` path and the `runId`.
3. For each task, in the order `next` gives:
   - `dk goal start --run <runId> --task <id>`
   - Edit files only inside `worktree` and only within the task's `writePaths`. Do not commit.
   - `dk goal finish --run <runId> --task <id> --summary "<what changed>"`. It commits, runs the
     checks and records the evidence. If `checkFailed` is set, fix the cause and finish again.
   - If you cannot finish it: `dk goal block --run <runId> --task <id> --summary "<why>"`, then ask
     the user.
4. When the user changes the scope, use `dk goal steer --run <runId> --input <file>` with
   `{"kind":"add","task":{...},"reason":"..."}` or `{"kind":"annotate","note":"...","reason":"..."}`.
5. Run `dk goal close --run <runId>`. It repeats the checks and starts two independent reviewers in
   separate Droid sessions (this spends credits). If they request changes, the findings are in the
   error: add a task for the fix with `goal steer`, do it, and close again.
6. Report the branch. Do not merge or push it unless the user asks.

To take over an interrupted run in a new session: `dk run resume --run <runId> --session <id>`.
For several independent tasks, `dk-team` can run them in parallel.

Arguments: $ARGUMENTS
