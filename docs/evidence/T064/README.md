# T064 — live pilot through `droid exec`

`live-e2e.json` is the unedited report of one full run of `scripts/e2e-live.mjs`: four scenarios passed and `plugin` failed on the untracked `.factory/` described below. `live-plugin.json` is the rerun of that scenario after the fix, which changed two skill texts, one error message and the fixture. The other four were not repeated on that last bundle. The reports hold no prompts, transcripts, paths or credentials.

```sh
DK_LIVE_SMOKE=1 node scripts/e2e-live.mjs --out docs/evidence/T064/live-e2e.json
DK_LIVE_SMOKE=1 node scripts/e2e-live.mjs --only plugin --out docs/evidence/T064/live-plugin.json
```

Each scenario uses a new temporary Git repository. The script removes the plugin and the marketplace again.

| Scenario | What it proves |
|---|---|
| `plugin` | The plugin installs from the local marketplace. A real Droid session starts a run through the skill and the hook binds that session. A second session follows the ultragoal skill to a closed goal without workers. |
| `cancel` | `dk cancel` stops a running worker; the run ends `cancelled`, nothing reaches the goal branch, and `run resume` and `team run` refuse with exit 4. |
| `team` | Two workers overlap in separate worktrees and the result passes the final gates. |
| `quality` | UltraQA repairs a seeded bug. Two reviewers block a second seeded bug. |
| `autopilot` | Interview answers from a script, then planner, reviewers, worker and QA. The process is killed while a worker runs; the same command finishes the goal. A separate probe checks the behavior of the result. |

## Defects the live runs found

- Reviewers saw only the one-line goal and rejected behavior a task asked for. They now receive every task with its acceptance criteria.
- Releasing the run lock could collide with its own renewal and hide the real outcome. The release now waits.
- A command denied by the host ended the whole worker. The retry now runs without `Execute`; autonomy stays `low`.
- The project-scoped install leaves an untracked `.factory/`, and the model hid it to pass the clean-checkout rule. The error now names the files and the skill tells the model to ask the user.
- A malformed `--run` value crashed the CLI. It now exits 2.

Two full runs each had one failing scenario: `autopilot` (second and third defect; that run then completed with the same command on the fixed bundle) and `plugin` (fourth defect).

## Limits

Windows 11 only, few runs, and small fixtures. The interview answers were scripted. Model behavior varies, so a later run can differ. The preferred review model GPT-6.2 Sol is not offered by this CLI version; the sessions used the default model.
