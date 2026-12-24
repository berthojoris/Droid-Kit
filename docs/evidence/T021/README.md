# T021 — Update, uninstall and recovery

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).
Owner: leader.
Scope: `packages/core/src/setup/`, `packages/core/test/setup/`.

## What was implemented

- Added `planUpdate` / `applyUpdate`: version preflight, exact expected-version checks, semver
  downgrade refusal unless explicitly allowed, setup-plan reuse, and a persisted ownership check.
  A missing or malformed `.omd/install.json` refuses the operation instead of guessing which
  files belong to OMD.
- Added `planUninstall` / `applyUninstall`: remove only the managed AGENTS block whose digest
  matches the ownership record, remove a settings file only when setup created it and it is still
  pristine, and remove the ownership manifest. Modified settings, user-owned settings, unmanaged
  AGENTS files and backups are preserved.
- The manifest now records how the managed block was inserted (`createdFile`,
  `separatorBefore`, newline style). Uninstall can restore the original AGENTS bytes exactly,
  including removing an AGENTS file that setup created and that contains only its block.
- Added persistent update/uninstall transactions under `.omd/backups/<label>-<timestamp>/`.
  A transaction stores exact copies of AGENTS, settings and the manifest plus a `snapshot.json`
  phase record (`prepared`, `committed`, `rolled-back`, `rollback-conflict`, `rollback-failed`).
- On an in-process write failure, the transaction restores only files whose current bytes match
  the planned write. A concurrent edit that cannot be proven to be ours is left untouched and
  reported as `rollback-conflict`, never silently overwritten.
- All update/uninstall writes reuse canonical parent containment, atomic writes and typed
  `SetupError` failures. The uninstall dry run performs no writes.

Demo transcript: [`demo.txt`](demo.txt).

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| Version checks | `refuses a missing manifest, a version mismatch, and a semver downgrade` covers missing ownership, exact expected-version mismatch, and refusal; `allowDowngrade` is separately exercised |
| Owned registry | Update and uninstall require `.omd/install.json`; the setup tests check recorded paths, block hash, created settings hash and merge policy |
| No legacy overwrite | Update refuses a project with no manifest; uninstall of unmanaged AGENTS is a no-op; malformed manifests fail closed |
| Uninstall preserves user assets | Tests cover modified settings, pre-existing user settings, unmanaged AGENTS and repeated uninstall; the first uninstall restores the original AGENTS bytes exactly |
| Recovery policy | `restores the pre-update files when the update fails after a write` checks byte restoration and `rolled-back` metadata; the concurrent-edit test checks `rollback-conflict` and preservation |
| Screwed-up upgrade recovery | Simulated failure during the manifest write; AGENTS and manifest are restored, transaction metadata remains for inspection |
| Idempotence | Reinstalling the same version returns `changed: false`; a second uninstall is a no-op |

Targeted verification:

```text
pnpm exec vitest run packages/core/test/setup
Test Files  2 passed (2)
Tests       22 passed (22)
```

Repository gates:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (45 files, 505 tests)
pnpm build          exit 0  (regenerated 28 plugin files, no content drift)
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

## Limitations

- This is the core maintenance API. The `/omd-setup` and uninstall command wrappers, JSON
  output and exit-code mapping are still later CLI work; users cannot invoke these functions
  directly from Droid yet.
- Transactions recover in-process failures. An orphaned `prepared` snapshot after a process
  crash is retained for manual inspection but is not automatically replayed on the next run.
- There is no cross-process lock around update/uninstall. Each phase re-reads expected hashes,
  and rollback refuses unowned changes, but a writer racing the final rename remains outside the
  guarantee until the operator CLI adds locking.
- Setup-created plugin files are installed by the native marketplace, not copied by this module;
  native plugin removal remains the marketplace operation covered by T061.
- Only Windows 11 executed. The Linux/macOS matrix remains T059.
