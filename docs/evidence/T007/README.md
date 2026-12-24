# T007 domain schemas evidence

Task: Zod run/task/event/agent/evidence/plan/config types and schema versions.
Result: VERIFIED on Windows 11. Owner: leader; delegated implementation to a worker subagent using
the inherited session model. No live Droid call was made for this task.

## Schema inventory

All persisted types are inferred from strict Zod schemas and exported through
`packages/core/src/index.ts`:

- Primitives: `SCHEMA_VERSION` (1), UTC timestamps with real calendar validation, SHA-256,
  Git object IDs, opaque IDs, absolute and repo-relative paths, argv, role/autonomy/effort enums.
- Run: 14 workflow states, plan revision, roots, timestamps, optional budgets.
- Task: 11 task states, dependencies, write paths, acceptance criteria, attempts, lease, evidence.
  `assertAcyclicDependencies` rejects duplicate IDs, self-dependencies, unknown dependencies and
  cycles with typed errors.
- Event: a 14-member discriminated union with a strict payload per event type, plus an envelope
  for routing. Unknown keys are rejected at every level.
- Evidence: base/result commits, diff digest, argv, cwd, timestamps, artifacts, test results,
  reviewer, status.
- Plan: revision, status, path, digest, approval, review receipt; `assertPlanReceiptMatches`
  rejects a receipt whose revision or digest differs.
- Agent: spec (role, cwd, tools, model, autonomy, effort, timeout, task, prompt ref) and sanitized
  record (backend, session ref, status, timestamps). No keys or arbitrary environment.
- Config: `schemaVersion`, optional `stateRoot`, `execution`, `models`, `features`, `logging`,
  `git`; `DEFAULT_CONFIG` matches `examples/omd.settings.example.json` and a drift test parses
  that example directly.

## Migration

`migrateEvent` reads a pre-release v0 event fixture (`schemaVersion: 0`, legacy `ts`, no
`prevHash`), renames `ts` to `at`, stamps version 1 and validates the result. Unsupported
versions raise `UnsupportedSchemaVersionError` with the received version. Ambiguous or malformed
v0 shapes raise `DomainError('invalid-input')`.

## Fixtures

10 valid fixtures and 10 invalid fixtures under `packages/core/test/fixtures/schema/`. The test
suite asserts one declared case per file on disk, so a fixture cannot be added without a parser or
rejection assertion. Invalid cases cover bad UUIDs, unknown keys, self-dependency, bad timestamps,
event type/payload mismatch, bad digests, ended-before-started evidence, plan receipt mismatch,
out-of-range config, and unknown agent-record keys.

## Commands and exit codes

| Command | Exit |
|---|---|
| `pnpm format:check` | 0 |
| `pnpm lint` | 0 |
| `pnpm typecheck` | 0 |
| `pnpm test` | 0, 16 files / 209 tests |
| `pnpm build` | 0 |
| `pnpm exec tsc -p tsconfig.eslint.json --noEmit` | 0 |

The domain suite is 203 tests across 10 files; the other 6 tests are the existing package,
contract, and POC layout smokes.

## Limitations

- No state-transition legality table or cross-document invariant checks are encoded; those belong
  to the journal/workflow layers (T008 onward).
- `models.roles` is an open lowercase role record so the documented `code-reviewer` key parses;
  mapping settings roles to runtime agent roles is a later task.
- Only schema version 1 and the v0 event migration exist; config/task/evidence migrations are not
  yet needed.
- Timestamp calendar validation uses Zod's ISO datetime check; the reject tests pin the behavior.
