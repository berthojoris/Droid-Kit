# T003 SDK proof-of-concept status

## Completed

- Installed `@factory/droid-sdk` 0.12.0 with TypeScript 7.1.2 and `@types/node` 26.6.12 under `spikes/sdk-probe`.
- A strict TypeScript probe imports `configure`, `createSession`, `listModels`, `AutonomyLevel`, `ReasoningEffort`, and `ToolConfirmationOutcome`.
- `createSession` options were validated by the compiler: `cwd`, `autonomyLevel`, `permissionHandler`, `restrictToolIds`, `modelId`, and `reasoningEffort`.
- `pnpm exec tsc --noEmit` exits 0.

## Blocked: live SDK session

`node run-probe.mjs` exits 1 before opening a session:

```text
{"step":"fatal","errorName":"AuthenticationError","errorMessage":"No Factory API key found. The SDK needs FACTORY_API_KEY set, or `apiKey` passed to `configure()`; it does not use a `droid login` on this machine. Create a key at https://app.factory.ai/settings/api-keys."}
```

`FACTORY_API_KEY` is not set in this environment. The SDK deliberately does not reuse the CLI login. No credential was searched for, extracted, or copied.

## Consequence for the architecture

The adapter must treat authentication as a capability split:

- SDK backend: requires `FACTORY_API_KEY` or an explicitly configured key; cannot rely on the CLI login.
- Exec backend: uses the installed CLI and its native login; proven by T002 live runs.

The SDK path stays experimental until a key is supplied and the live session, streaming, interrupt, tool scoping, reasoning, and unknown-model tests run.

## Safe next action

Provide `FACTORY_API_KEY` through the environment or an approved secret store, then run:

```text
cd spikes/sdk-probe
node run-probe.mjs
```

Do not commit the key or place it in repository files.
