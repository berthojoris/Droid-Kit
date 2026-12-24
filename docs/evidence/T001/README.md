# T001 discovery evidence

Captured on 2026-12-24 from the live environment at `C:\DEKSTOP\TYPESCRIPT\oh-my-droid`.
The sanitized command outputs in this directory are the source of `compatibility.json`.

## Environment

| Item | Observed |
|---|---|
| Droid CLI | 1.41.0 |
| Droid path | `C:\Users\ajoris\bin\droid.exe` |
| Node.js | v24.19.0 |
| pnpm | 11.24.0 |
| npm | 12.2.3 |
| Git | 2.56.1.windows.2 |
| OS | Microsoft Windows 10.0.26200 |

## Commands and exit codes

| Command | Exit | Fixture |
|---|---|---|
| `droid --version` | 0 | `droid-version.txt` |
| `droid --help` | 0 | `droid-help.txt` |
| `droid exec --help` | 0 | `droid-exec-help.txt` |
| `droid plugin --help` | 0 | `droid-plugin-help.txt` |
| `droid plugin marketplace --help` | 0 | `droid-plugin-marketplace-help.txt` |
| `droid plugin list` | 0 | `droid-plugin-list.txt` |
| `droid doctor --help` | 0 | `droid-doctor-help.txt` |
| `droid exec --list-tools` | 0 | `droid-tools.txt` |
| `droid exec --list-tools --output-format json` | 0 | `droid-tools.json` |
| `droid exec --list-tools --model gpt-6.1-sol` | 0 | `tools-gpt-6.1-sol.txt` |
| `droid exec --list-tools --model gpt-6.1-sol --reasoning-effort high` | 0 | `tools-gpt-6.1-sol-high.txt` |
| `droid exec --list-tools --model gpt-6.2-sol` | 0 | `tools-gpt-6.2-sol.txt` |
| `droid exec --list-tools --model not-a-real-model` | non-zero | `tools-invalid-model.txt` |
| `pnpm exec tsc --noEmit` in `spikes/sdk-probe` | 0 | `sdk-probe.txt` |

## Key findings

- `droid exec --list-tools --output-format json` reports 302 tools: 281 read, 2 edit, 19 execute. 280 are allowed by default in read-only mode and 22 are blocked.
- `gpt-6.2-sol` is accepted by model validation but does not appear in the `droid exec --help` model list. A deliberately invalid id is rejected, so acceptance is a real validation result; inference is still unproven.
- The native plugin layout, hook event names, plugin-root variables, and skill frontmatter match `docs/DROID_CAPABILITIES.md` and the official docs retrieved on 2026-12-24.
- `@factory/droid-sdk` 0.12.0 declares `minimumDroidVersion: 1.0.0` and requires Node.js 20 or later. A strict TypeScript probe importing `configure`, `createSession`, `listModels`, `AutonomyLevel`, and `ToolConfirmationOutcome` compiles with TypeScript 7.1.2.

## Limitations

- Tool lists are account- and configuration-specific; they are not a universal default.
- Model acceptance in `--list-tools` does not prove a live inference call succeeds.
- Hook payloads are documented but not yet captured locally; T004 covers that.
- Only Windows was exercised here. Linux and macOS verification remain open.
- `droid-exec-help.txt` contains the CLI's literal `fk-...` placeholder for `FACTORY_API_KEY`; it is not a credential.
