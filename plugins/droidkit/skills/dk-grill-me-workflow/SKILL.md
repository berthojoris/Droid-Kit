---
name: dk-grill-me-workflow
description: Resolve open decisions one question at a time with code-informed recommendations.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Execute
---

# DroidKit Grill Me

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Clarify the requested outcome before work begins. Keep the interview in the parent session.
Only write DroidKit artifacts during the interview. Existing permissions and review gates apply.

1. If there is no run yet, start one and keep its `runId`:
`dk run start --session <id>`. The id is the "DroidKit session id" in your context. If you do not
see one, leave `--session` out; the run works, but the Stop hook will not continue it for you.
2. Inspect relevant code, tests and docs first. Never ask what the code can answer. If the task
   is missing, ask what outcome the user wants, offering plausible starting points from the repo.
   Wait for a task before starting the interview. If resuming, use `dk interview show --run <runId> --interview <id>`.
3. Start with `dk interview start --run <runId> --input <file>`. Keep the returned `interviewId`.
   Example input: `{"profile":"standard","brief":"<request>","repoFacts":["<path and finding>"],"knownDimensions":["dependencies"]}`.
   Choose quick, standard or deep as requested. Mark only fully settled dimensions from the brief
   or evidence as known (intent, scope, constraints, acceptance, dependencies). Use [] if unsure.
4. While `asking`, use the pending dimension as guidance. Follow dependencies between decisions,
   test assumptions against concrete edge cases and adapt after each reply. Recheck the code
   before asking. Ask one question at a time in the user's language and wait for their reply.
   Use the host's question picker when available, otherwise a numbered list. Give 2-5 distinct
   choices with the recommended answer first, labeled (Recommended), and a short reason.
   Allow a number, a write-in answer or Skip. Never treat silence, cancellation or a skipped
   question as agreement. On cancellation stop immediately. If no substantive choice remains
   except a skipped issue, explain its impact and wait for direction instead of repeating it.
5. Record the exact question, ordered options and reason, plus the actual choice text or write-in:
   `{"presentation":{"prompt":"<question>","options":["<recommended>","<alternative>"],"rationale":"<why>"},"answer":"<reply>","clarityUpdates":[{"dimension":"scope","clarity":0.9}]}`.
   For Skip keep the presentation and replace answer and clarityUpdates with `"skipped":true`.
   Run `dk interview answer --run <runId> --interview <id> --question <question.id> --input <file>`.
   Update every dimension the reply resolves. Use 1 for settled facts, 0.9 for actionable answers.
   Keep material uncertainties open. Never invent answers. For a correction use
   `dk interview revisit --run <runId> --interview <id> --question <earlier-id>` once.
6. If `blocked` at the cap, ask whether to narrow scope or accept explicit assumptions.
   Run `dk interview cap --run <runId> --interview <id> --input <file>` with `{"decision":"narrow"}`
   or `{"decision":"accept-assumptions","assumptions":["<agreed assumption>"]}`. Restart with a
   narrower brief only after the user supplies it.
7. When `ready`, summarize decisions and unresolved risks. Only finalize when aligned. Use
   `dk interview finalize --run <runId> --interview <id> --input <file>` with
   `{"acceptanceCriteria":["<testable>"],"nonGoals":[],"assumptions":[],"decisions":[]}`.
   Show the spec path. For discussion only, stop. For Autopilot return the id to its next step.
   With `/dk-plan`, follow `dk-plan-workflow` with this interview id and wait for explicit plan
   approval before any code changes. Otherwise continue the requested task within its permissions.

Arguments: $ARGUMENTS
