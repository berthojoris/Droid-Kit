# Portability

Status: **Windows 11 and Linux (WSL2 Ubuntu) are verified. macOS is configured in CI but has not been executed by this workspace.** T059 remains blocked on a macOS runner; no macOS result is claimed.

## Supported matrix

| Host | Status | Node | Evidence |
|---|---|---|---|
| Windows 11 native (PowerShell 7) | verified | 24.19.0 | Full suite, real Git worktrees and plugin gates; see `docs/evidence/T059/README.md` |
| Ubuntu 24.04 LTS (WSL2) | verified | 24.24.0 | Full suite, real Git worktrees and plugin gates; see `docs/evidence/T059/README.md` |
| macOS (GitHub `macos-latest`) | configured, not run | 24 | `.github/workflows/ci.yml`; awaiting an authorized CI run |

The supported baseline is Node.js 24 LTS or newer and pnpm 11.24.0, matching `package.json` and the frozen lockfile. WSL2 is a Linux userspace on a Windows kernel; it does not substitute for a native Ubuntu host or for macOS.

## Committed portability behavior

- Process execution is argv-based with `shell: false`; arguments are passed literally, including spaces and Unicode, and NUL or line breaks are rejected before spawn.
- A working directory must be an absolute host path. Windows drive and UNC paths and POSIX paths are classified by `hostPathFlavor`, not by the host process platform.
- Path containment uses the path flavour of the supplied root, so a Windows-form path is checked with `path.win32` even when a test runs on Linux.
- State writes use a unique temporary file followed by an atomic rename. Spaces and Unicode are supported in the target directory.
- The line-process adapter frames LF and CRLF, split chunks and a final unterminated line.
- Symlinks, junctions and non-file state paths are rejected with `lstat`; real-path containment is checked separately.
- Real Git worktrees use argv only. Linked-worktree create, status, commit, cherry-pick, conflict abort and removal pass on Windows and Linux.
- The `dk` executable is emitted with a POSIX shebang and is verified after build. This proves the artifact shape, not native installation on macOS.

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
$env:DK_TEST_GIT='1'; pnpm exec vitest run packages/core/test/worktrees/node-git.test.ts
```

Linux (from a clone on the Linux filesystem, not `/mnt/c` node_modules):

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
DK_TEST_GIT=1 pnpm exec vitest run packages/core/test/worktrees/node-git.test.ts
```

The WSL run used a fresh clone at `~/dk-t059` with Linux `node_modules`; Windows `node_modules` must not be reused. The full suite passed with the same 847 tests and 7 opt-in skips as Windows.

## CI

`.github/workflows/ci.yml` runs the frozen install, format check, lint, typecheck, tests, build, bundle check and manifest verification on `ubuntu-latest`, `windows-latest` and `macos-latest`. It uses Node 24 and pnpm 11.24.0. The workflow has read-only contents permission and no credentials.

## Known limits

- macOS has not run locally or in an authorized CI run. Case-insensitive APFS behavior, `launchd`-free child handling and the macOS Git build remain unverified.
- The Linux run was WSL2 Ubuntu, not a bare-metal Ubuntu runner. Kernel process behavior is the WSL2 kernel.
- The real-Git suite is opt-in through `DK_TEST_GIT=1`; the regular CI command skips those seven cases. A release gate should run that suite on at least one host per OS.
- The Windows real-Git run took about 4.5 minutes and had highly variable individual durations; timing is not a performance claim.
- Path checks are lexical plus a separate real-path check. The `lstat`/read sequence is not atomic against a concurrent local attacker.
- `skipLibCheck` is on because the declaration files of `@factory/droid-sdk` 0.12.0 are about 11 MB: a clean `tsc -b` ran out of memory on Linux with Node's 2 GB default heap. Our own sources are still fully checked.
- Uncommitted tree of 2026-12-25: the CI commands exit 0 on Windows 11 and, from a clean copy, on Ubuntu 24.04 under WSL2 (985 passed, 7 skipped on both).
