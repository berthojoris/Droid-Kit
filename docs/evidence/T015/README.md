# T015 — SDK adapter (mock contract complete, live smoke blocked)

Status: BLOCKED on the T003 live credential. The adapter and mock contract are implemented and
tested; no live SDK turn is claimed.
Owner: leader.
Scope: `packages/droid-adapter/src/sdk/`, `packages/droid-adapter/test/sdk/`,
`packages/droid-adapter/src/prompt.ts`, `packages/droid-adapter/src/exec/engine.ts`.

## Implemented contract

The adapter maps the public `@factory/droid-sdk` 0.12.0 methods, not an invented transport:

| SDK surface | OMD use |
| --- | --- |
| `createSession` | Explicit `cwd`; `modelId`; `reasoningEffort` mapped to the SDK enum; `interactionMode: auto` plus `autonomyLevel` for off/low/medium/high; `restrictToolIds` for the allow-only tool list; bounded `abortSignal` |
| `resumeSession` + `DroidSession.updateSettings` | Reopens the same id, then applies model/effort/autonomy; a different returned id is a `state-conflict` |
| `DroidSession.stream` | Message-level assistant, tool call, tool result, error, token usage and terminal result events |
| `DroidSession.interrupt` / `close` | Cancellation and bounded session cleanup; an idle interrupted session is closed immediately |
| `DroidSession.waitForBackgroundWork` | A passing turn result is not reported until SDK background work settles |
| `permissionHandler` | Always selects `cancel`, including Task requests relayed to the session |
| `askUserHandler` | Returns the validated cancelled AskUser result, so an SDK question cannot hang the worker |
| `listModels` | Capability discovery; a missing key or empty model list is a fail-closed blocker |

Mapped events never invent a provider field. A known SDK event with an invalid payload is a
protocol failure and produces an `unknown` result, not a false pass. Token cost is reported as
unknown; token counts are passed through when the SDK supplies them. Raw prompts, session ids and
SDK errors are not logged.

The prompt-file helper was extracted from the exec engine so both adapters enforce the same
cwd-relative realpath and one MiB boundary.

## Verification

```text
pnpm exec vitest run packages/droid-adapter/test/sdk
Test Files  2 passed (2)
Tests       16 passed (16)

pnpm exec tsc -b --pretty false
exit 0  (compiles against the installed @factory/droid-sdk 0.12.0 types)

pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (43 files, 483 tests)
```

The 16 tests cover:

- create options: cwd, model, autonomy, effort, allow-only tool list and abort signal;
- assistant/tool/result/usage mapping and session close;
- permission and question defaults in the production facade (compile-time against the real SDK
  signatures; mock engine tests exercise the same handler surface);
- abort cancellation, SDK interrupt and session close;
- a passing result withheld until background work settles, plus background failure becoming an
  unknown result;
- malformed known events becoming `sdk-protocol` and an unknown result;
- stalled stream and stalled session-open timeouts;
- discover success and authentication/model-list failure;
- resume settings, a mismatched resumed id, invalid backend and an aborted start;
- idle interrupt closing the session and removing it from the engine map.

## Acceptance status

| Acceptance | Status |
| --- | --- |
| Mock contract | PASS — 16 tests, actual SDK type compile |
| Result prior to worker end not complete | PASS in the mock contract — the result is withheld until `waitForBackgroundWork` settles |
| Live smoke | BLOCKED — T003 has no `FACTORY_API_KEY`; SDK returns `AuthenticationError` and does not reuse the CLI login |

T003 evidence: [`../T003/sdk-live.txt`](../T003/sdk-live.txt). No credential was searched for,
extracted, copied or written.

Safe next action: provide a scoped `FACTORY_API_KEY` through the environment or approved secret
store, then run the probe and a bounded read-only SDK session; only that result can clear the live
gate. The exec backend remains the proven path until then.

## Limitations

- The default `loadFactorySdkFacade` is lazy; mock tests inject a facade and never start a real
  daemon. They do not establish live SDK behavior, auth or plan compatibility.
- `resumeSession` cannot install a new allow-only list; the SDK retains the list from creation. The
  adapter applies model/effort/autonomy but does not claim it can widen or narrow a resumed scope.
- Background-work waiting is bounded by the agent timeout; on timeout the adapter reports an
  `unknown` result and closes the session.
- Only Windows 11 was executed.
