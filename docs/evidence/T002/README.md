# T002 plugin POC evidence

Verified on 2026-12-24 against Droid CLI 1.41.0 on Windows 11.

## What was tested

1. Build a local marketplace with one native plugin at `spikes/plugin-poc/omd-poc-marketplace`.
2. Register the marketplace and install `omd-hello@omd-poc-marketplace` at project scope in a throwaway Git repository under the system temp directory.
3. Run the plugin skill through `droid exec`, and a Read-only session through the same plugin.
4. Uninstall the plugin, remove the marketplace, and compare the before/after plugin lists.

## Observed results

| Step | Result | Evidence |
|---|---|---|
| `droid plugin marketplace add <local path>` | exit 0, marketplace registered | `add-marketplace.txt`, `marketplace-list-after-add.txt` |
| `droid plugin install omd-hello@omd-poc-marketplace --scope project` | exit 0, installed version `ab6cec0` | `install.txt` |
| `droid plugin list --scope project` | `Enabled`, source `project` | `plugin-list-project.txt` |
| `droid exec --auto low --model gpt-6.2-sol --output-format json "/omd-hello"` | exit 0, skill activated, result `OMD_PLUGIN_POC_OK` | `exec-skill.json` |
| `droid exec ... --only-tools Read` | exit 0, `Read` called once, first line returned | `exec-read.json` |
| `droid plugin uninstall ... --scope project` | exit 0 | `uninstall.txt` |
| `droid plugin marketplace remove omd-poc-marketplace` | exit 0 | `remove-marketplace.txt` |
| Baseline restoration | plugin list and marketplace list match the pre-test baseline | `baseline-plugin-list.txt`, `after-plugin-list.txt`, `baseline-marketplace-list.txt`, `after-marketplace-list.txt` |

The installed `VERSION` value is the marketplace repository commit hash, not the plugin manifest version. The manifest still declares `0.0.1`.

## Layout notes

- The first install attempt ran from a non-Git subdirectory of this repository, so Droid treated the repository root as the project and wrote `.factory/settings.json` there. That file contained only the `enabledPlugins` entry created by the test and was removed.
- The verified run used a standalone Git repository in the system temp directory. Its `.factory/settings.json` contained only `enabledPlugins`.
- The temp sandbox and isolated home were deleted after the test. The user plugin list and marketplace list were verified back to baseline: `core@factory-plugins` disabled and no marketplaces.

## Commands

```text
droid plugin marketplace add <repo>/spikes/plugin-poc/omd-poc-marketplace
droid plugin install omd-hello@omd-poc-marketplace --scope project
droid plugin list --scope project
droid exec --auto low --model gpt-6.2-sol --output-format json "/omd-hello"
droid exec --auto low --model gpt-6.2-sol --only-tools Read --output-format json "Read README.md ..."
droid plugin uninstall omd-hello@omd-poc-marketplace --scope project
droid plugin marketplace remove omd-poc-marketplace
```
