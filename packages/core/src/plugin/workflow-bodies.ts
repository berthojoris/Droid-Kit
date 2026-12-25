/**
 * Step-by-step bodies of the workflow skills. Droid replaces `${DROID_PLUGIN_ROOT}` when it loads a
 * skill, so every command runs the CLI that ships inside the plugin.
 */
export const RUNTIME_NOTE = [
  'In the steps below, `dk` stands for this exact command:',
  '',
  '```',
  'node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"',
  '```',
  '',
  'Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0',
  'means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message',
  'and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write',
  'the JSON to a file such as `.dk/input.json` first and pass the path.',
].join('\n');

const RUN_START = `If there is no run yet, start one and keep its \`runId\`:
\`dk run start --session <id>\`. The id is the "DroidKit session id" in your context. If you do not
see one, leave \`--session\` out; the run works, but the Stop hook will not continue it for you.`;

export const GRILL_ME_BODY = `Clarify the requested outcome before work begins. Keep the interview in the parent session.
Only write DroidKit artifacts during the interview. Existing permissions and review gates apply.

1. ${RUN_START}
2. Inspect relevant code, tests and docs first. Never ask what the code can answer. If the task
   is missing, ask what outcome the user wants, offering plausible starting points from the repo.
   Wait for a task before starting the interview. If resuming, use \`dk interview show --run <runId> --interview <id>\`.
3. Start with \`dk interview start --run <runId> --input <file>\`. Keep the returned \`interviewId\`.
   Example input: \`{"profile":"standard","brief":"<request>","repoFacts":["<path and finding>"],"knownDimensions":["dependencies"]}\`.
   Choose quick, standard or deep as requested. Mark only fully settled dimensions from the brief
   or evidence as known (intent, scope, constraints, acceptance, dependencies). Use [] if unsure.
4. While \`asking\`, use the pending dimension as guidance. Follow dependencies between decisions,
   test assumptions against concrete edge cases and adapt after each reply. Recheck the code
   before asking. Ask one question at a time in the user's language and wait for their reply.
   Use the host's question picker when available, otherwise a numbered list. Give 2-5 distinct
   choices with the recommended answer first, labeled (Recommended), and a short reason.
   Allow a number, a write-in answer or Skip. Never treat silence, cancellation or a skipped
   question as agreement. On cancellation stop immediately. If no substantive choice remains
   except a skipped issue, explain its impact and wait for direction instead of repeating it.
5. Record the exact question, ordered options and reason, plus the actual choice text or write-in:
   \`{"presentation":{"prompt":"<question>","options":["<recommended>","<alternative>"],"rationale":"<why>"},"answer":"<reply>","clarityUpdates":[{"dimension":"scope","clarity":0.9}]}\`.
   For Skip keep the presentation and replace answer and clarityUpdates with \`"skipped":true\`.
   Run \`dk interview answer --run <runId> --interview <id> --question <question.id> --input <file>\`.
   Update every dimension the reply resolves. Use 1 for settled facts, 0.9 for actionable answers.
   Keep material uncertainties open. Never invent answers. For a correction use
   \`dk interview revisit --run <runId> --interview <id> --question <earlier-id>\` once.
6. If \`blocked\` at the cap, ask whether to narrow scope or accept explicit assumptions.
   Run \`dk interview cap --run <runId> --interview <id> --input <file>\` with \`{"decision":"narrow"}\`
   or \`{"decision":"accept-assumptions","assumptions":["<agreed assumption>"]}\`. Restart with a
   narrower brief only after the user supplies it.
7. When \`ready\`, summarize decisions and unresolved risks. Only finalize when aligned. Use
   \`dk interview finalize --run <runId> --interview <id> --input <file>\` with
   \`{"acceptanceCriteria":["<testable>"],"nonGoals":[],"assumptions":[],"decisions":[]}\`.
   Show the spec path. For discussion only, stop. For Autopilot return the id to its next step.
   With \`/dk-plan\`, follow \`dk-plan-workflow\` with this interview id and wait for explicit plan
   approval before any code changes. Otherwise continue the requested task within its permissions.`;

const PLAN_SHAPE = `\`\`\`json
{"title":"...","summary":"...","affectedPaths":[{"path":"src/x.ts","change":"..."}],
 "dependencyOrder":["..."],
 "acceptanceCriteria":[{"criterion":"...","verification":"<how to check it>","kind":"test|command|artifact|review|manual"}],
 "failureAndRollback":"...","risks":[{"risk":"...","mitigation":"..."}],
 "complexity":"low|medium|high","nonGoals":[],"assumptions":[]}
\`\`\``;

export const PLAN_BODY = `Write a plan another engineer can execute. Do not edit project files.

1. ${RUN_START}
2. If the request includes /dk-grill-me, run dk-grill-me-workflow first unless its spec is already finalized. Wait for explicit approval of the resulting plan before edits.
   Read the code the plan touches. Every path must be real or clearly new.
3. Write the plan as JSON:
${PLAN_SHAPE}
   \`affectedPaths\` is also the limit for later edits: a change outside it is rejected.
4. Run \`dk plan create --run <runId> --input <file>\`. Add \`--interview <id>\` when a finalized
   interview exists. The default mode needs a review; for a small change the user wants without a
   review, add \`"mode":"direct"\` to the JSON (not together with \`--interview\`).
5. Show the user the plan. Next is \`dk-ralplan\`, or \`dk-ultragoal\` for a direct plan.`;

export const RALPLAN_BODY = `Get a plan reviewed by an architect and a critic before anyone executes it.

1. Without a plan, create one first: follow the \`dk-plan-workflow\` steps and keep its \`planId\`.
2. Run \`dk ralplan start --plan <planId>\`. Modes: \`interactive\` (default, the user decides twice),
   \`deliberate\` (no user gate, deeper reviews), \`advisory\` (never authorizes execution).
3. In \`draft-review\`, show the user the plan and ask for their decision. Record exactly what they
   said: \`dk ralplan review --plan <planId> --verdict approve|reject [--finding "<reason>"]\`.
   Never record an approval the user did not give.
4. Run \`dk ralplan run --plan <planId>\`. It starts the architect and then the critic as separate
   read-only Droid sessions, which spends model credits and can take minutes.
5. In \`revision-required\`, fix every finding in the plan JSON and run
   \`dk ralplan revise --plan <planId> --input <file>\`; then repeat from step 3. After five rounds the
   review blocks: tell the user instead of trying again.
6. In \`awaiting-final\`, ask the user for final approval and record it as in step 3.
7. \`approved\` means the plan may be executed with \`dk-ultragoal\`.`;

const GOAL_SHAPE = `\`\`\`json
{"title":"...","objective":"...",
 "tasks":[{"id":"T1","title":"...","objective":"...","dependencies":[],"writePaths":["src/x.ts"],
           "acceptanceCriteria":["..."]}],
 "checks":{"setup":[],"tasks":{},"final":[["node","--run","test"]]},
 "invariants":[{"invariant":"<a rule the design must keep>","source":"<where it comes from>"}]}
\`\`\`
   Checks are argv arrays that run without a shell, and only exit code 0 passes. Use \`node --run
   <script>\` for package scripts. \`setup\` runs once in a new worktree (for example an install). A
   task without its own entry in \`checks.tasks\` uses \`final\`. Checks cannot be changed later, so
   show them to the user before you continue.`;

export const ULTRAGOAL_BODY = `Execute an approved plan task by task. The runtime decides what counts as done, not you.

1. You need the \`planId\` of an approved plan. Write the goal as JSON:
${GOAL_SHAPE}
2. The project must have no uncommitted or untracked files. If it has,
   show them to the user and wait. Never commit, stash, move, ignore or delete them yourself. Then run
   \`dk goal create --plan <planId> --input <file>\`. It creates the branch \`dk/<planId>\` in its own
   worktree; keep the \`worktree\` path and the \`runId\`.
3. For each task, in the order \`next\` gives:
   - \`dk goal start --run <runId> --task <id>\`
   - Edit files only inside \`worktree\` and only within the task's \`writePaths\`. Do not commit.
   - \`dk goal finish --run <runId> --task <id> --summary "<what changed>"\`. It commits, runs the
     checks and records the evidence. If \`checkFailed\` is set, fix the cause and finish again.
   - If you cannot finish it: \`dk goal block --run <runId> --task <id> --summary "<why>"\`, then ask
     the user.
4. When the user changes the scope, use \`dk goal steer --run <runId> --input <file>\` with
   \`{"kind":"add","task":{...},"reason":"..."}\` or \`{"kind":"annotate","note":"...","reason":"..."}\`.
5. Run \`dk goal close --run <runId>\`. It repeats the checks and starts two independent reviewers in
   separate Droid sessions (this spends credits). If they request changes, the findings are in the
   error: add a task for the fix with \`goal steer\`, do it, and close again.
6. Report the branch. Do not merge or push it unless the user asks.

To take over an interrupted run in a new session: \`dk run resume --run <runId> --session <id>\`.
For several independent tasks, \`dk-team\` can run them in parallel.`;

export const TEAM_BODY = `Run the open tasks of a goal with parallel Droid workers.

1. You need a goal from \`dk-ultragoal\` step 2. Look at it with \`dk goal show --run <runId>\`. Parallel
   work only helps when tasks do not depend on each other and have separate \`writePaths\`.
2. Tell the user that each task is a separate Droid session that spends credits, and get their
   agreement on the number of workers.
3. Run \`dk team run --run <runId> --workers <1-8>\` with a long command timeout. Each worker edits its
   own worktree; the runtime commits, checks and integrates one task at a time, and rolls back a
   task that breaks the checks. When all tasks pass, it runs the same final gates as \`goal close\`.
4. On exit code 3, read \`tasks\` and the error. Running the command again retries failed tasks until
   their attempts run out. Do not edit the worktree while it runs.
5. To stop: \`dk cancel <runId>\`. The workers end and the run stays stopped.`;

export const AUTOPILOT_BODY = `Take a clarified request through plan, review, execution and QA without further questions.

1. Do the interview first with the \`dk-grill-me-workflow\` steps. Autopilot never invents the
   user's answers.
2. Agree with the user on the check commands, for example \`{"final":[["node","--run","test"]]}\`, and
   write them to a file. The planner cannot choose commands itself.
3. Tell the user what will happen: a planner, two plan reviewers, one worker per task and two code
   reviewers run as separate Droid sessions and spend credits. Wait for their agreement.
4. The project must have no uncommitted or untracked files. If it has,
   show them to the user and wait. Never commit, stash, move, ignore or delete them yourself. Then run
   \`dk autopilot run --run <runId> --interview <id> --checks <file> [--workers <n>]\` with a long
   command timeout.
5. Exit code 0 means every phase passed; report the branch. On exit code 3 report the blocker. After
   an interruption the same command continues where it stopped.
6. Never merge, push or release the result unless the user asks.`;

export const ULTRAQA_BODY = `Try to break the result of a goal with real commands.

1. You need a run with a goal whose worktree has no uncommitted changes.
2. Pick commands for the scenarios that matter: \`normal\`, \`malformed-input\`, \`unicode-input\`,
   \`interruption\`, \`resume-cancel\`, \`stale-state\`, \`dirty-worktree\`, \`hung-command\`, \`flaky-test\`,
   \`deceptive-success\`, \`injection\`. A scenario needs a command that really exercises it.
3. Write \`{"validators":[{"flag":"tests","scenario":"normal","argv":["node","--run","test"]}],"maxCycles":3}\`
   and run \`dk ultraqa run --run <runId> --input <file>\`. Flags: \`tests\`, \`build\`, \`lint\`,
   \`typecheck\`, \`interactive\`, \`custom\`.
4. \`--repair\` lets a Droid worker fix the code between cycles (this spends credits). It cannot leave
   the plan's paths.
5. Report \`failures\`, \`flaky\` and \`missingScenarios\` as they are. A scenario without a command was
   not tested.`;

export const CODE_REVIEW_BODY = `Get two independent opinions on a finished change.

1. The change must be committed and checked out. Find the base, for example \`origin/main\`.
2. Run \`dk code-review run --base <ref> --objective "<what the change is for>"\`. A code reviewer and
   an architecture reviewer read the exact diff in separate read-only Droid sessions (this spends
   credits).
3. Show the findings by severity with file and line. Check each one in the code before you agree
   with it, and say so when you think a reviewer is wrong.
4. Exit code 3 means changes are requested. Fix them only when the user asks. Never post the review
   anywhere without permission.`;

export const CANCEL_BODY = `Stop a run for good.

1. Find the id with \`dk status --json\` if the user did not give one. If several runs exist, ask.
2. Run \`dk cancel <runId> --reason "<reason>"\`. Workers of the run stop, and the Stop hook no longer
   continues any session bound to it.
3. Tell the user that a cancelled run cannot be resumed. Its branch and worktree stay; remove them
   only when the user asks.`;

export const DOCTOR_BODY = `Check whether DroidKit can work here. This changes nothing.

1. Run \`dk doctor --json\`. It checks Node, Git, the Droid CLI, the plugin scope and the hooks.
2. For each failed check, report its message and the fix. Do not apply a fix without permission.
3. \`dk doctor --live\` also spends one model turn to prove that a Droid session starts. Offer it; do not
   run it unasked.`;

export const SETUP_BODY = `Install the project files DroidKit manages.

1. Run \`dk setup --json\` for a preview, and show the user which files would change.
2. After they agree, run \`dk setup --apply\`. Existing files are backed up, text outside the managed
   section of AGENTS.md is kept, and a section the user edited stops the command.
3. \`dk uninstall\` previews the removal; \`--apply\` performs it.`;
