# T006 — Scaffold evidence

Task: monorepo, tsconfig, pnpm lockfile, lint, test, build scripts, and CI mocks.
Result: VERIFIED locally on Windows 11 with a fresh frozen install.

## Toolchain observed

| Tool | Version |
|---|---|
| Node.js | v24.19.0 |
| pnpm | 11.24.0 |
| TypeScript | 5.9.3 |
| ESLint | 10.17.0 |
| typescript-eslint | 8.77.0 |
| Vitest | 5.1.2 |
| Prettier | 3.10.3 |

TypeScript is pinned to 5.9.3 because typescript-eslint 8.77.0 declares a peer range of
`>=4.8.4 <6.1.0`. The T001 SDK compile probe used TypeScript 7.1.2; the workspace uses 5.9.3 so
lint and type-aware rules work. Revisit when typescript-eslint supports TypeScript 7.

## Fresh-copy validation

A copy without `node_modules`, `dist`, `.git`, or `docs` was created under the system temp
directory. All commands ran in that copy.

```
pnpm install --frozen-lockfile  exit 0
pnpm format:check               exit 0
pnpm lint                       exit 0
pnpm typecheck                  exit 0
pnpm test                       exit 0  (6 files, 6 tests)
pnpm build                      exit 0
pnpm verify:plugin              exit 0  plugin manifest valid
```

The temporary copy was removed after validation.

## What was added

- Root `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.npmrc`, `.editorconfig`.
- Strict `tsconfig.base.json`; project references for `@omd/core`, `@omd/droid-adapter`,
  `@omd/cli`, and `@omd/mcp`.
- ESLint flat config, Prettier config, Vitest config, and a lint-only tsconfig.
- CI workflow at `.github/workflows/ci.yml` for Ubuntu, Windows, and macOS with Node 24.
- Contract test for the example plugin manifest and a structural test for the T002 POC plugin.
- `scripts/verify-plugin.mjs` and an opt-in live-smoke guard script.

## Limitations

- CI has not run on GitHub yet; this is local evidence only.
- The opt-in live smoke script intentionally exits 2 until a real harness is implemented.
- No orchestration runtime code is included; T007 starts the domain layer.
