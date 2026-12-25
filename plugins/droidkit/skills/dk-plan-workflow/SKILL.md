---
name: dk-plan-workflow
description: Create a structured implementation plan with paths, dependencies, criteria and risks.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Execute
---

# DroidKit Plan

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Write a plan another engineer can execute. Do not edit project files.

1. If there is no run yet, start one and keep its `runId`:
`dk run start --session <id>`. The id is the "DroidKit session id" in your context. If you do not
see one, leave `--session` out; the run works, but the Stop hook will not continue it for you.
2. If the request includes /dk-grill-me, run dk-grill-me-workflow first unless its spec is already finalized. Wait for explicit approval of the resulting plan before edits.
   Read the code the plan touches. Every path must be real or clearly new.
3. Write the plan as JSON:
```json
{"title":"...","summary":"...","affectedPaths":[{"path":"src/x.ts","change":"..."}],
 "dependencyOrder":["..."],
 "acceptanceCriteria":[{"criterion":"...","verification":"<how to check it>","kind":"test|command|artifact|review|manual"}],
 "failureAndRollback":"...","risks":[{"risk":"...","mitigation":"..."}],
 "complexity":"low|medium|high","nonGoals":[],"assumptions":[]}
```
   `affectedPaths` is also the limit for later edits: a change outside it is rejected.
4. Run `dk plan create --run <runId> --input <file>`. Add `--interview <id>` when a finalized
   interview exists. The default mode needs a review; for a small change the user wants without a
   review, add `"mode":"direct"` to the JSON (not together with `--interview`).
5. Show the user the plan. Next is `dk-ralplan`, or `dk-ultragoal` for a direct plan.

Arguments: $ARGUMENTS
