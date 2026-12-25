export const HELP_TEXT = `Usage: dk <command> [options]

Inspect
  status [id]            Read a run or goal
  hud                    Show the most recent run
  supervision            Report stale, blocked or failed runs
  doctor [--live]        Check the installation; --live spends one model turn

Workflow (JSON output; --input takes a file or - for stdin)
  run          start [--session] | resume --run [--session] [--authorize]
  interview    start | answer | revisit | cap | finalize | show   (--run, --interview)
  plan         create --run --input [--interview] | show --plan | card --plan
  ralplan      start --plan [--mode] | review --plan --verdict | run | revise | show
  goal         create --plan --input | start | finish | block | fail | steer | close | show
  cancel <run>             Stop a run for good

Workflow with Droid workers (spends model credits; --model, --timeout-minutes)
  team run --run [--workers]                  Run the remaining goal tasks in parallel
  ultraqa run --run --input [--repair]        Bounded validator cycles
  code-review run --base [--head]             Two independent read-only reviews
  autopilot run --run --interview --checks    Plan, review, execute and verify

Knowledge and policy
  wiki                   list | search | read | add | lint | delete
  session                usage | search | friction | timeline | export
  catalog                Roles and commands in this build
  legacy [name]          Replacement for a retired surface
  git-master             Check a Git action against policy
  notifications          Check a channel; --send delivers a test message
  ask                    Check whether an external advisor may be used
  code-intel             codegraph | sparkshell -- <argv>
  workstreams            Check the workstreams gate

Install
  setup | update | uninstall   Preview; add --apply to write
  auth                         Show which Droid backend is used

Every command accepts --json. Project commands accept --project <absolute-path>.
`;
