# T022 — Doctor and smoke

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).
Owner: leader.
Scope: `packages/core/src/doctor/`, `packages/core/test/doctor/`, read-only environment probes.

## What was implemented

- Added a pure `runDoctor` evaluator with nine checks: `cli`, `engine`, `auth`, `models`,
  `worktree`, `hooks`, `plugin-scope`, `settings`, and optional `state`.
- Reports have three distinct readiness levels so a static check cannot masquerade as a live
  runtime:
  - `installedReady`: static checks pass (auth excluded);
  - `runtimeReady`: static checks pass and a live auth smoke passed;
  - `productionReady`: same as `runtimeReady`, kept as the documented release field.
- A live auth smoke is opt-in. `skip` mode reports `skipped`; a requested live smoke that did not
  run is a warning, and a failed live smoke makes the report `not-ready`.
- Explicit models must exist in the discovered catalog; `inherit` is host-owned and needs no
  catalog entry. A missing model is diagnosed, never silently substituted.
- Plugin scope is checked exactly. Installing at `user` while `project` was requested reports
  `installed at user scope but project scope was requested`.
- Hook registration requires all nine observed Droid events and zero malformed registrations.
  A short or malformed set fails the report.
- Invalid CLI, engine, worktree, manifest, settings or state probes each produce a typed issue.
  The optional state probe is reported as `skipped` when omitted.
- Input is strict Zod-validated, including unknown-field rejection. The report is validated by
  `doctorReportSchema` and includes a caller-injected UTC timestamp.

The module is read-only: it performs no filesystem writes, no process spawn and no network call.
Callers collect probes; that keeps the evaluator deterministic and prevents the diagnostic itself
from changing state.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| Read-only checks | `runDoctor` is pure and takes a validated snapshot; all writes/process probes happen outside this module |
| Real auth smoke optional | `warns when a requested live smoke does not run`; `turns a simulated auth failure into not-ready instead of a false green`; `treats skip mode as skipped even if a caller-supplied auth status says fail` |
| Probe model | `rejects an undiscovered explicit model but accepts inherit` |
| Worktree and hooks | `fails malformed or missing hook registrations`; the missing-everything test includes worktree unavailability |
| Report false-green | Failed live auth, missing model, malformed hooks, scope mismatch, invalid settings and unwritable state all produce `not-ready`; static-only readiness has `runtimeReady: false` |
| Static pass + simulated auth fail stays not-ready | `turns a simulated auth failure into not-ready instead of a false green` asserts `installedReady: true`, `runtimeReady: false`, `status: not-ready` |
| Scope mismatch diagnosed | `diagnoses a plugin scope mismatch` asserts the exact issue text |

Targeted verification:

```text
pnpm exec vitest run packages/core/test/doctor
Test Files  1 passed (1)
Tests       11 passed (11)
```

Repository gates (T022 final):

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (46 files, 516 tests)
pnpm build          exit 0  (regenerated 28 plugin files, no content drift)
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

## Real probe snapshot

[`static-probes.txt`](static-probes.txt) records the read-only probes on the development host:

- `droid --version` is `1.41.0`.
- `droid plugin list` shows only `core@factory-plugins disabled project`; Oh My Droid is not
  currently installed, so a real doctor run must not claim installed readiness.
- The packaged hook config contains all nine registered events.
- The T001 model probe accepted `gpt-6.1-sol` with exit 0 (302 tools listed).
- The installed SDK package is `0.12.0`; its types compile, but live auth was not run.

[`report.json`](report.json) is the actual report from that snapshot (static checks pass, plugin
`none`, auth `skipped`). It correctly reports:

```text
status not-ready
installedReady false
runtimeReady false
issues plugin-scope: Oh My Droid is not installed
```

This is intentional: the bundle verifies, but the plugin is not installed in this repository, so
the environment is not installed-ready. No live auth or model request was attempted, and no green
status is claimed.

The two required failure scenarios are also recorded against a fully installed static snapshot:

- [`simulated-auth-fail.json`](simulated-auth-fail.json): all static checks pass, the simulated
  live smoke fails, and the report is `not-ready` with `installedReady: true` and
  `runtimeReady: false`.
- [`scope-mismatch.json`](scope-mismatch.json): the plugin is installed at `user` scope while
  `project` was requested; the report is `not-ready` with the exact scope issue.

Artifact digests (SHA-256):

```text
43925baf9eb8ee05326ccee4fce32d58c1ebf9b13dbe7f77fe93f6bd8b57651a  report.json
67bfa0b1fae7627670bacafa3bb516f4077ecc2e51badd05c098355343e665c3  static-probes.txt
7a71517b6f9a9af34419499f11f73b298834857201113fffbad7ebdb91e091ec  report-summary.txt
1fd5c9f1f486bbcafbd90dd42e314b6a5ea490f46e2195b3f35ef074c7c36262  simulated-auth-fail.json
05a03f91c97a3658ef3c905b52c820de87f0bd94436e1c462c385f12461fe2e2  scope-mismatch.json
```

The report was generated at the fixed probe time `2026-12-24T11:00:00.000Z` so the artifact is
reproducible. It is evidence of the evaluator against the recorded probe snapshot, not proof that
the host is runtime-ready.

## Limitations

- This is the core report and probe contract. The `/omd-doctor` command wrapper, JSON output and
  exit-code mapping are later CLI work; users cannot invoke it from Droid yet.
- No live auth smoke ran: `FACTORY_API_KEY` is absent and T015 remains blocked. The SDK does not
  reuse the CLI login, and no credential was searched for.
- The doctor evaluates caller-provided probes. It does not itself run `droid` or inspect installed
  plugin directories; those collectors belong to the CLI integration.
- The actual model inventory is account-specific. The static probe only shows that the CLI accepts
  the model id; it does not establish entitlement for another account.
- Only Windows 11 executed. Linux/macOS probes remain part of the platform matrix (T059).
