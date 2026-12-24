# T017 — Role catalog and droid generation

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).
Owner: leader.
Scope: `packages/core/src/roles/`, `packages/core/test/roles/`, `AGENT_ROLES`,
`READ_ONLY_ROLES`.

## What was implemented

- Added the canonical `ROLE_CATALOG` of 18 active/internal droids. Each entry records the upstream
  OMX role, stable runtime role, display name, description, status, policy, routing tier, exact
  native tool allowlist, mission and output contract.
- Added `OMX_ROLE_RECORDS` for all 30 rows in `docs/PARITY_MATRIX.md`, including 12 merged or
  deprecated names. `assertRoleCatalogParity` runs at module load and rejects:
  - an active/internal parity row without a generated droid;
  - a generated droid without an active/internal parity row;
  - a merged target that does not exist;
  - duplicate droid names, OMX roles or runtime roles;
  - a status mismatch or a droid name that is not `omd-` plus its OMX role.
- Added `renderDroidMarkdown` and the constrained `parseDroidMarkdown`:
  - default `model: inherit`;
  - explicit models are accepted only when present in a discovered `ModelCatalog`;
  - `reasoningEffort` is emitted only for an explicit model that advertises the effort;
  - frontmatter keys are limited to `name`, `description`, `model`, `reasoningEffort` and
    `tools`; unknown keys, malformed JSON and an effort with `inherit` fail closed.
- Read-only droids receive only `Read`, `Grep`, `Glob`, `LS`, `WebSearch` and `FetchUrl`. The
  catalog schema rejects any read-only entry that contains `Edit`, `Write`, `Execute`, `Bash` or
  `Task`. The runtime `READ_ONLY_ROLES` policy now includes the added read-only runtime roles
  `analyst`, `code-reviewer` and `vision`.
- Internal roles (`team-executor`, `code-simplifier`) are marked in the prompt as leader-only;
  merged names resolve to their target droid instead of producing duplicate files.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| Canonical agent catalog | `ROLE_CATALOG`; entries are strict-schema parsed at import |
| YAML droid frontmatter/policies | `renderDroidMarkdown` emits the constrained five-key frontmatter and policy body; `parseDroidMarkdown` round-trips it |
| Model validation | `renders only validated explicit models and supported efforts`; missing catalog, unknown model, unsupported effort and effort-with-inherit all throw typed errors |
| Merged roles | `maps all 30 OMX roles and generates every active or internal droid`; 18 droids + 12 merged/deprecated mappings |
| Every active/internal role discovered | Parity check above runs eagerly and is also called in the test suite |
| Read-only agent cannot edit | `keeps every read-only role unable to receive a write tool`; catalog schema test rejects a read-only droid with `Edit`; T010 policy guard covers the runtime roles |
| Prompt is designed for Droid | Bounded role mission, explicit operating policy, no nested workers, no unsafe bypass, explicit BLOCKED outcome |

Targeted verification:

```text
pnpm exec vitest run packages/core/test/roles
Test Files  1 passed (1)
Tests       8 passed (8)
```

Repository gates:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (39 files, 455 tests)
pnpm build          exit 0
```

## Limitations

- T017 defines and tests the catalog and renderer but does not write files into the plugin bundle;
  T018 owns bundle generation, manifest wiring and install-contract tests.
- `renderDroidMarkdown` emits only the constrained frontmatter subset used by this project. It is
  not a general YAML writer.
- The model catalog is injected from discovery; no live `listModels` call is made here.
- Only Windows 11 executed. Generated Markdown is platform-neutral, but plugin discovery on Linux
  and macOS remains in the T059 matrix.
