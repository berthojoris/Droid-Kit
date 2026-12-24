# T020 — Scoped setup and managed merge

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).
Owner: leader.
Scope: `packages/core/src/setup/`, `packages/core/test/setup/`,
`packages/core/src/index.ts`.

## What was implemented

- Added a pure `planSetup` dry run and `applySetup` executor for the two documented scopes:
  - project: `<root>/AGENTS.md`, `.omd/settings.json`, `.omd/install.json`;
  - user: `~/.factory/AGENTS.md`, `~/.omd/settings.json`, `~/.omd/install.json`.
- Added owned managed blocks in `AGENTS.md` with explicit begin/end markers. Existing text,
  line endings and unmanaged regions are preserved. A block is only replaced when its digest
  matches the persisted ownership hash; edited, duplicate, unbalanced or unverifiable markers
  stop the plan before any write.
- Added `.omd/install.json` as the persisted ownership record: scope, plugin version, merge
  policy, AGENTS block hash, settings path and pristine created hash, and the bounded backup
  list. A malformed, foreign-scope or foreign-path manifest fails closed.
- Added `--merge-agents` / `--no-merge-agents` equivalents as `mergeAgents`, inherited from the
  manifest when omitted. `clearMergeAgentsPolicy` stores `null` without deleting an already
  owned block.
- Added exact-content backups before changing `AGENTS.md`. Backup names use the injected clock
  and a bounded collision suffix; the manifest records the paths.
- Setup settings are strict-parsed before use. An existing valid file is preserved byte-for-byte;
  an absent file is created from `DEFAULT_CONFIG`; invalid JSON or schema stops setup.
- Writes use the reviewed atomic temp/fsync/rename helper. A second preflight after directory
  creation rejects concurrent file changes, and canonical parent checks reject symlink or
  junction escapes before a write. Files larger than 4 MiB are rejected at the boundary.

The public API is `planSetup`, `applySetup`, `resolveSetupPaths`, `NodeSetupFs` and the strict
`setupManifestSchema`. The command wrapper and user-facing `/omd-setup` wiring remain later work.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| User/project scope | `supports user scope without writing project files` checks both path sets; project paths are asserted in the first and settings tests |
| Dry run | `does not write anything for a preview and rejects a concurrent edit`; the demo reports `preview wrote settings: false` before apply |
| Managed blocks | `appends an owned block...` checks CRLF preservation; `rejects duplicate, unbalanced, and unverified managed blocks` covers dirty/malformed markers |
| Backups | First test compares the backup byte-for-byte with the original; the version-update test keeps two backups when the timestamp collides |
| Persisted merge policy | `honors persisted merge policy and clear policy...` checks explicit disable, inherited disable, `null` after clear, and an unchanged owned block |
| Idempotence | Second plan is `changed: false`, apply creates no backup, and AGENTS/settings bytes are unchanged |
| Existing AGENTS preserved | The original prefix is asserted after append; updated blocks only replace the owned span |
| Existing settings preserved | `preserves a valid existing settings file...` compares the exact bytes and records `created: false` |
| Dirty managed region stops | Dirty edit test expects `conflict/managed-block-modified`; no apply runs |
| Fails closed | Malformed manifest, invalid settings, directory target, symlink target, missing root and concurrent change all stop before content writes |

Demo transcript: [`demo.txt`](demo.txt).

```text
pnpm exec vitest run packages/core/test/setup/setup.test.ts
Test Files  1 passed (1)
Tests       14 passed (14)
```

Repository gates:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (44 files, 497 tests)
pnpm build          exit 0  (regenerated 28 plugin files, no content drift)
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

## Limitations

- This is the core planning/application layer, not a packaged `/omd-setup` command. CLI argument
  parsing, JSON output and exit-code mapping are still required before a user can invoke it from
  Droid or the optional CLI.
- Setup has no cross-process lock. It re-reads every target before writing and refuses a changed
  plan, but a writer racing the final rename is outside the current guarantee; a lock belongs to
  the operator CLI integration.
- Update/uninstall and rollback are T021. The manifest now carries the ownership information they
  need, including a pristine settings digest, but no removal path exists yet.
- Live Droid discovery of the generated `AGENTS.md` block was not executed; the block syntax is
  ordinary Markdown and the path is the documented project root. Live install smoke remains T018.
- Only Windows 11 executed. Path handling uses the existing platform-aware helpers, but the
  Linux/macOS matrix remains T059.
