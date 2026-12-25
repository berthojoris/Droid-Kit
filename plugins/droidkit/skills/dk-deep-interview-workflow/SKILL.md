---
name: dk-deep-interview-workflow
description: Clarify an ambiguous brief one parent question at a time and persist a spec.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Execute
---

# DroidKit Deep Interview

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Turn an unclear request into a specification the user agreed to. Do not edit project files.

1. If there is no run yet, start one and keep its `runId`:
`dk run start --session <id>`. The id is the "DroidKit session id" in your context. If you do not
see one, leave `--session` out; the run works, but the Stop hook will not continue it for you.
2. Read the repository until you know which facts matter. Never ask what the code can answer.
3. Write `{"profile":"quick|standard|deep","brief":"<the request>","repoFacts":["<fact with path>"]}`
   and run `dk interview start --run <runId> --input <file>`.
4. While `status` is `asking`: put the returned question to the user in the words of this project,
   one question at a time, and wait. Never answer for the user. Then write
   `{"answer":"<their answer>","clarityUpdates":[{"dimension":"<question.dimension>","clarity":0.0-1.0}]}`
   and run `dk interview answer --run <runId> --interview <id> --input <file>`. Score clarity
   honestly: 0.9 means an engineer could act on it without another question.
5. If `status` is `blocked`, ask the user to narrow the scope or accept named assumptions. Record it
   with `dk interview cap` and `{"decision":"narrow"}` or
   `{"decision":"accept-assumptions","assumptions":["..."]}`.
6. When `status` is `ready`, write `{"acceptanceCriteria":["<testable>"],"nonGoals":[],"assumptions":[],"decisions":[]}`
   and run `dk interview finalize --run <runId> --interview <id> --input <file>`.
7. Show the user the path in `spec`. Continue with `dk-ralplan` only when they want a plan.

Arguments: $ARGUMENTS
