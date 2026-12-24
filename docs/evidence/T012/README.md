# T012 — Config and routing

Status: implementation complete; workspace gates run during M1 integration.

## Scope

- `packages/core/src/config/merge.ts`: pure merge of user, project and explicit settings layers
  over `DEFAULT_CONFIG`, with the documented precedence (`explicit > project > user > defaults`).
  Layers must be JSON objects. Unknown keys, unsupported schema versions, unsafe keys and
  cross-field violations fail closed through the strict Zod schema. Caller layers are not mutated.
- `packages/core/src/routing/`: validates a native model capability catalog, resolves a request
  through the explicit, role and tier chain, and returns either an exact catalog model or native
  `inherit`.
  - An exact model id must exist in the catalog. A requested effort must be listed as supported
    by that model; a model with no reasoning control rejects every effort.
  - `allowFallback: false` makes the first unavailable reference terminal. When true, resolution
    continues and records every skipped reference in `fallbackFrom`; reaching `inherit` is a
    valid host-owned fallback.
  - A duplicate-id catalog, an empty catalog with exact references, an unknown tier and a
    malformed role all produce typed blockers rather than a guessed route.
- `redactRoutingConfig` emits only schema version, execution backend/autonomy, tier and role
  references, fallback policy and catalog metadata. State paths, logging, git and feature
  settings are not included.

## Verified locally

```text
pnpm format:check          exit 0
pnpm lint                  exit 0
pnpm typecheck             exit 0
pnpm test                  exit 0 — 24 files / 316 tests
pnpm build                 exit 0

pnpm exec vitest run packages/core/test/config packages/core/test/routing
32 tests passed (11 config + 21 routing)
```

The full gates include both modules after they were exported from `@omd/core`.

## Decisions

- The catalog is an injected capability list, not a hardcoded model table. T001 showed model
  availability is account-specific, so settings alone can never prove a model or effort exists.
- `inherit` skips catalog validation because the host owns selection; it is never rewritten to a
  guessed model id.
- No automatic fallback without `models.allowFallback: true`, and no fallback to an unconfigured
  model. The only implicit fallback target is host `inherit`.
- A host default effort is reported for diagnostics but not passed explicitly: the route leaves
  the native default untouched unless the caller requested an effort.
