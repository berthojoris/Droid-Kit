# T018 — Generated native plugin bundle

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0, Droid CLI 1.41.0).
Owner: leader.
Scope: `packages/core/src/plugin/`, `packages/core/test/plugin/`, `plugins/oh-my-droid/`,
`scripts/generate-plugin.mjs`, `tests/e2e/plugin-bundle.test.ts`, `.github/workflows/ci.yml`.

## What was implemented

- Added a pure `generatePluginBundle` that emits the complete native plugin layout from the T017
  role catalog:
  - `.factory-plugin/plugin.json` metadata;
  - 18 `droids/omd-*.md` files;
  - `skills/omd-role-guide/SKILL.md` and `commands/omd-roles.md`;
  - `hooks/hooks.json` for all nine documented events and a side-effect-free hook placeholder;
  - `output-styles/omd-evidence.md`, `mcp.json`, and a dependency-free `runtime/omd.mjs` plus
    generated `runtime/catalog.json`.
- Every generated path is schema-validated for traversal and case-insensitive collisions. The
  command, skill, output style and droid names are disjoint.
- Added `scripts/generate-plugin.mjs`:
  - refuses to overwrite a directory without the expected generated manifest;
  - removes stale generated files;
  - supports `--check` for CI drift detection.
- Added `check:plugin` to the root scripts and CI. `pnpm build` now compiles TypeScript and
  regenerates the bundle.
- The shipped runtime is plain `.mjs` and reads its generated metadata with Node built-ins; no
  TypeScript, `tsx`, `ts-node` or workspace import is needed on the user machine.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| Generate manifest, skills, commands, droids, hooks, styles, runtime | Bundle contains 28 files: manifest, MCP config, README, skill, command, two hook files, output style, two runtime files and 18 droids |
| Packaged fixture loads | Installed from a temporary local marketplace at project scope in a throwaway Git repository; `droid plugin list` reported `oh-my-droid@omd-t018-marketplace Enabled project my1bqnj5` |
| Actual command discovery | `droid exec --auto low --model gpt-6.1-sol --output-format json "/omd-roles"` exit 0; the generated skill returned all 18 roles with their policy/tier; session `4a352919-2c4a-48fc-ab7e-7bc6196e4aca` |
| No name collision | `tests/e2e/plugin-bundle.test.ts` checks 21 case-insensitive surface names (18 droids + skill + command + style); pure schema test rejects a case-insensitive path collision |
| No TypeScript runtime | E2E test rejects `.ts`, `.tsx`, `.mts` and `.cts` files and executes `runtime/omd.mjs` with Node alone |
| Manifest valid | `pnpm verify:plugin` now validates `plugins/oh-my-droid/.factory-plugin/plugin.json` |
| Hook paths | The hook config uses `${DROID_PLUGIN_ROOT}/hooks/omd-hook.mjs` and never contains `--skip-permissions-unsafe` |

Targeted verification:

```text
pnpm exec vitest run packages/core/test/plugin tests/e2e/plugin-bundle.test.ts
Test Files  2 passed (2)
Tests       12 passed (12)

node scripts/generate-plugin.mjs --check
plugin bundle is current (28 files)

pnpm verify:plugin
plugin manifest valid: .../plugins/oh-my-droid/.factory-plugin/plugin.json
```

Live installation evidence: [`live-install.txt`](live-install.txt). Bundle digests:
[`bundle.sha256`](bundle.sha256).

Repository gates:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (41 files, 467 tests)
pnpm build          exit 0
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

## Limitations

- The `hooks/omd-hook.mjs` file is a generated, side-effect-free placeholder. T019 owns the real
  hook bridge, payload validation and bounded continuation.
- The only workflow surface in this bundle is the generated read-only `/omd-roles` command and
  role-guide skill. Planning, execution, team, quality and operator workflows remain later tasks;
  the bundle does not claim them.
- The `runtime/omd.mjs` file exposes only `version` and `catalog` metadata. It is not the CLI or
  workflow runtime.
- `mcp.json` is present with no servers; MCP is optional and not implemented yet.
- Only Windows 11 was executed for the live install. The generated layout is platform-neutral,
  but Linux/macOS installation remains in the T059 matrix.
