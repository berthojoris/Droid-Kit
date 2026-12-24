# M2 — Native integration gate

Status: PARTIAL. The PLAN.md install/native-capability gate passed, but the full M2 task set is not
complete because T015's live SDK smoke remains blocked by T003.

Scope: T015–T022, `packages/droid-adapter/`, `packages/core/src/plugin/`,
`packages/core/src/hooks/`, setup/doctor and the generated `plugins/oh-my-droid` bundle.

## Task status

| Task | Status | Evidence |
| --- | --- | --- |
| T015 SDK adapter | BLOCKED (live credential), mock contract complete | `docs/evidence/T015/` |
| T016 Exec adapter | VERIFIED | `docs/evidence/T016/` |
| T017 Role generator | VERIFIED | `docs/evidence/T017/` |
| T018 Plugin bundle | VERIFIED | `docs/evidence/T018/` |
| T019 Hook bridge | VERIFIED | `docs/evidence/T019/` |
| T020 Setup and managed merge | VERIFIED | `docs/evidence/T020/` |
| T021 Update, uninstall and recovery | VERIFIED | `docs/evidence/T021/` |
| T022 Doctor and smoke | VERIFIED | `docs/evidence/T022/` |

## PLAN.md exit gate

PLAN.md asks for a clean plugin install and a known native capability smoke.

| Gate | Verification |
| --- | --- |
| Clean plugin install | The generated 28-file bundle installed from a temporary local marketplace into a throwaway project. Droid reported `oh-my-droid@marketplace Enabled project`. Uninstall removed only that plugin; the pre-existing `core@factory-plugins disabled project` entry remained and no marketplace was left behind. |
| Plugin discovery and components | `/omd-roles` returned all 18 generated roles (T018 session `4a352919-2c4a-48fc-ab7e-7bc6196e4aca`). Droid accepted the manifest, skill, command, droids, output style and nine hook registrations. |
| Native hook execution | The packaged `hooks/omd-hook.mjs` received a real Stop event for session `dc686c77-d2c6-493e-821f-8c7c5c30d346`, matched one seeded owned run, emitted one documented block decision and persisted `attempts: 1`; the cap prevented a second continuation (T019). |
| Native exec session | `droid exec` completed a real read-only turn and resumed the same session by `-s`; both commands exited 0 and reported the same `session_id` (T019 live probe, T016 adapter tests). |
| Known native capability probe | `droid` 1.41.0, the documented nine hook events, the packaged model probe (`exit 0`), and SDK 0.12.0 types compile (T022). |
| No false readiness | The real doctor report is `not-ready` on `plugin-scope` because the plugin is not installed in the repository, and a simulated SDK auth failure remains `runtimeReady: false` (T022). |

## Repository gates

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (48 files, 537 tests)
pnpm build          exit 0  (28 generated plugin files, no drift)
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

## Why the full gate is not marked PASSED

T015 maps the installed SDK 0.12.0 types and passes its 16 mock-contract tests, but the live SDK
path requires `FACTORY_API_KEY`. The SDK does not reuse the CLI login and returns
`AuthenticationError` without a key. No credential was searched for, extracted or synthesized.
The exec backend is live-proven; the SDK backend is not. Treating T015 as complete would claim
unverified live SDK compatibility.

The native hook path is live-proven for `Stop` only. Real `SubagentStop` and `Notification`
payloads remain uncaptured because the native `Task` tool is policy-blocked at low/medium autonomy
and no notification was emitted. Linux and macOS plugin-root and hook execution remain T059.

## What can proceed

M3 planning tasks depend on T007, T018 and T019, all verified. They do not require a live SDK
session. T023 and other planning-only work may proceed while T015 stays blocked, provided planning
never edits user source and no M2 completion is claimed.

## Safe next action

Provide a scoped `FACTORY_API_KEY` through the environment or an approved secret store, then run a
bounded read-only SDK smoke. Do not commit the key. Do not reuse a credential from another machine
or account. Separately, capture real `SubagentStop`/`Notification` payloads under authorized policy
and run the T019 runtime on Linux and macOS.
