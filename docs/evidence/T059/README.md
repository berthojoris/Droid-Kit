# T059 — Linux/macOS portability

Status: **BLOCKED on the macOS runner and a native Linux host.** Windows 11 and Linux (WSL2 Ubuntu) are green, including real Git worktrees. macOS is configured in CI but has not been executed, so this evidence does not claim a green three-OS matrix.

## Scope

- `packages/core/src/testing/fake-git.ts`: path containment now uses the host path flavour instead of native `path.relative`.
- `packages/core/test/platform/process.test.ts`: Unicode argv and a Unicode/space working directory.
- `.github/workflows/ci.yml`: format check added to the existing Windows/Linux/macOS matrix.
- `docs/PORTABILITY.md`: support matrix, commands, committed behavior and limits.
- `docs/evidence/T059/README.md`: this receipt.

## Verified hosts

| Host | Runtime | Result |
|---|---|---|
| Windows 11 10.0.26200 | Node 24.19.0, pnpm 11.24.0, Git 2.56.1.windows.2 | Full suite 848 passed, 7 opt-in skips; real Git worktrees 7 passed; format/lint/typecheck/build/check/verify exit 0 |
| Ubuntu 24.04.3 LTS (WSL2 kernel 6.6.87.2) | Node 24.24.0, pnpm 11.24.0, Git 2.43.0 | Full suite 848 passed, 7 opt-in skips; real Git worktrees 7 passed; format/lint/typecheck/build/check/verify exit 0 |
| macOS `macos-latest` | Node 24, pnpm 11.24.0 | **Not run.** CI is configured; no authorized runner was available. |

## Failure found and fixed

The first Linux run failed 11 `IntegrationLeader` cases with `PortError: worktree path is outside the repository`. `FakeGit.isInside` called native `path.relative` with Windows-form constants (`C:\repo`, `C:\repo\...`) while running on POSIX; native POSIX splitting treated the backslashes as literal characters and rejected an actually-contained path. The helper now calls `assertPathInside`, which selects `path.win32` or `path.posix` from `hostPathFlavor`. After the fix, the same 11 cases pass on Windows and Linux, and the full Linux suite is green.

This was a test-helper portability defect, not a production path-containment change. Production containment already used the flavour-aware `platform/paths` functions.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Windows and Linux test matrices execute | Windows full suite 848/848 non-skipped; Linux full suite 848/848 non-skipped; both exit 0 |
| Process cancellation works on POSIX and Windows | `process.test.ts` passes on both hosts: timeout, abort, output caps and sibling isolation |
| Real worktree behavior crosses both hosts | `OMD_TEST_GIT=1` `node-git.test.ts`: 7/7 passed on Windows and Linux, covering create/status/commit/cherry-pick/conflict/remove/integration workspace |
| Spaces, Unicode and CRLF are handled | `process.test.ts` passes Unicode argv and a `spaced ünïcode 日本 🧪` working directory; `atomic-write.test.ts` and `line-process.test.ts` pass in the full suite |
| Junctions and symlinks are rejected | Operator junction test, worktree junction test, and path tests pass in the full suites |
| CI targets all three OSes | `.github/workflows/ci.yml` matrix `ubuntu-latest`, `windows-latest`, `macos-latest`; format, lint, typecheck, test, build and bundle verification |
| macOS is proven | **Not met.** No macOS execution; T059 remains blocked. |

## Commands

Windows:

```powershell
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test -- --maxWorkers=4
pnpm build
pnpm check:plugin
pnpm verify:plugin
$env:OMD_TEST_GIT='1'; pnpm exec vitest run packages/core/test/worktrees/node-git.test.ts
```

Linux (fresh clone on the Linux filesystem):

```bash
source ~/.nvm/nvm.sh
nvm use 24
pnpm install --frozen-lockfile
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test -- --maxWorkers=4
pnpm build
pnpm check:plugin
pnpm verify:plugin
OMD_TEST_GIT=1 pnpm exec vitest run packages/core/test/worktrees/node-git.test.ts
```

## macOS next action

Run the existing workflow, or the same commands on an authorized macOS host, with Node 24 and pnpm 11.24.0. Record the full-suite counts, the opt-in real-Git result and every gate exit code. Then replace this blocked status with the macOS evidence. Do not claim a green three-OS matrix before that run.

## Limits

- WSL2 Ubuntu is a Linux userspace on a Windows kernel; it is not a bare-metal Ubuntu runner and does not prove a native kernel process tree.
- macOS case-insensitive APFS behavior, its Git build, executable installation and signal delivery remain unverified.
- The real-Git suite is opt-in and not part of the default CI command. A release gate should explicitly run it on every supported OS.
- The Windows real-Git run took about 4.5 minutes with high per-test variance; that is not a performance claim.
- No live Droid SDK, hook or native Task execution is exercised by this task.
