# T011 — Platform process and path ports

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).

## Scope

`packages/core/src/platform/` isolates host-specific behavior:

- `paths.ts` — `hostPathFlavor` / `isAbsoluteHostPath` reject relative, drive-relative (`C:foo`),
  rooted-without-drive (`\foo`) and NUL-bearing paths. `assertPathInside` uses the matching
  `path.win32`/`path.posix` implementation and rejects `..` escapes, sibling-prefix traps
  (`C:\root` vs `C:\root2`), mixed flavours and relative inputs while accepting spaces, Unicode,
  trailing separators and drive-case differences. `realPathInside` canonicalises both sides,
  re-checks containment and rejects symlink/junction escapes; missing paths fail as
  `realpath-failed`.
- `atomic-write.ts` — `writeFileAtomic(target, data, options)` opens a sibling temp file with
  `wx`, writes, fsyncs, renames over the target and fsyncs the parent directory. Windows and
  filesystems that cannot fsync a directory return a tolerated errno instead of a false failure.
  Any earlier failure closes and unlinks the temp file, leaving the original byte-identical.
- `process.ts` — `runProcess(options, deps)` spawns an argv vector with `shell: false`, an
  absolute cwd, an allowlisted environment and `windowsHide`. It captures stdout/stderr with
  byte caps, supports `timeoutMs` and `AbortSignal`, and returns
  `exited | timeout | aborted | output-overflow` with code, signal, output and duration. Only
  the tracked child is signalled; Windows uses argv `taskkill /PID <pid> /T /F` while the child
  is alive and then falls back to the tracked handle. No process-group or name-based kill exists.
- `errors.ts` / `index.ts` — stable `PlatformError` codes and the module barrel.

## Validation

```text
pnpm format:check          exit 0
pnpm lint                  exit 0
pnpm typecheck             exit 0
pnpm test                  exit 0 — 27 files / 359 tests
pnpm build                 exit 0

pnpm exec vitest run packages/core/test/platform
                           exit 0 — 3 files / 43 tests
```

Coverage includes: spaces/Unicode, `..` escapes, common-prefix siblings, mixed flavours,
relative rejection, symlink and junction escape (junction creation succeeded on this host),
inside-root links, missing targets, atomic replacement preserving the original on failure,
temp cleanup, tolerated Windows directory fsync, literal hostile argv under `shell:false`,
allowlisted environment, non-zero exit, timeout, abort, pre-aborted signal, stdout/stderr caps,
malformed executable, and a sentinel sibling that stays alive when the tracked child is killed.

## Limitations

- Linux and macOS process/path behavior is implemented with the portable branches but has not
  been executed here; T059 owns the real matrix run.
- POSIX cancellation terminates only the direct child, not its descendants. Windows terminates
  the child tree with `taskkill /T`. A detached process-group mode is intentionally absent.
- The API is a function with an injectable spawn, clock and platform. Runner-level active
  tracking and `cancelAll` belong to the facade in T014/T036.
- Empty argv entries are rejected as malformed rather than forwarded. This is conservative and
  can be relaxed if a real CLI case requires an empty argument.
- Directory fsync is a durability hint on Windows; the rename is still the atomic commit point.
