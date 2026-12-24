# Sources and research limits
Date: 24 December 2026 (Asia/Jakarta). Implementation baseline is OMX main package.json and plugin manifest version **0.28.5**. Retrieved GitHub file blob SHAs below (not commit SHAs); pin a single commit/tag in T005 before reuse because the branch can change between reads. Droid public docs describe current capabilities, SDK 0.12 series and changelog including CLI 1.37.0 on Dec 18, 2026; exact installed/latest available version and entitlements not verified. No local Droid execution, API login, live SDK call or actual integration test performed. No complete codebase audit or private Factory interface inspection; feature parity coverage is documented catalog + public surfaces, not every internal implementation. All recommendations, budgets, filenames, commands beginning omd and package names are proposals; owner can adjust. This is original engineering documentation, not a copy of upstream SKILL.md.

Pinned baseline (T005, 2026-12-24): annotated tag **v0.28.5**, tag object `be0d79379fb8eef807d916304305e58dfc01bf45`, peeled commit `6861cc7278851997c0d58f3fd095b3b81e3480d2`. At that tag, `templates/catalog-manifest.json` has schemaVersion 1, catalogVersion `2026.02.28.1`, 33 skills and 30 agents; the names match `docs/PARITY_MATRIX.md` with zero differences. SHA-256 inventory and download records: `docs/evidence/T005/`. The blob SHAs below were captured from main before this pin and remain research references, not the pinned state.

## Factory official references
| ID | Source | Relevance |
|---|---|---|
| D1 | https://docs.factory.com/droid-cli/cli-reference | native CLI flags and versions |
| D2 | https://docs.factory.com/harness/plugins | native manifests, marketplace, hooks, assets |
| D3 | https://docs.factory.com/harness/skills | skills and discovery/precedence |
| D4 | https://docs.factory.com/harness/subagents | custom droids, background, Task/TaskOutput/TaskStop, restrictions |
| D5 | https://docs.factory.com/harness/hooks | lifecycle, stdin/stdout, windows and cancel behavior |
| D6 | https://docs.factory.com/droid-cli/settings | role tiers, autonomy, config |
| D7 | https://docs.factory.com/sdk | SDK 0.12 capabilities |
| D8 | https://docs.factory.com/sdk/typescript | actual SDK examples, model/permission/workstreams |
| D9 | https://docs.factory.com/droid-exec/overview | headless execution, flags, defaults |
| D10 | https://docs.factory.com/droid-exec/stream-jsonrpc-reference | protocol schema |
| D11 | https://docs.factory.com/missions/overview | deprecation and replacement |
| D12 | https://docs.factory.com/workstreams/overview | successor orchestration |
| D13 | https://docs.factory.com/workstreams/your-computer | local desktop-only and remote limits |
| D14 | https://docs.factory.com/model-independence/byok | custom model IDs/key management |
| D15 | https://docs.factory.com/enterprise/security | native security and local/provider boundaries |
| D16 | https://docs.factory.com/changelog/release-notes | version notes |
| D17 | https://docs.factory.com/harness/agents-md | instructions and scope |
| D18 | https://docs.factory.com/harness/custom-slash-commands | command structure |
| D19 | https://docs.factory.com/api-reference/sessions | workstream explicit REST operations and reconciliation |
| D20 | https://docs.factory.com/workstreams/settings | org controls |
| D21 | https://docs.factory.com/droid-cli/quickstart | common native commands |
| D22 | https://docs.factory.com/enterprise/hierarchical-settings-and-org-control | managed settings |

## OMX GitHub snapshot
Repository https://github.com/Yeachan-Heo/oh-my-codex. Actual scanned file references:
| Path | Blob SHA |
|---|---|
| [templates/catalog-manifest.json](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/templates/catalog-manifest.json) | `328d6adb1046ea321b73609d80e97acdd0b039ff` |
| [package.json](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/package.json) | `2d84e115130be4b152e0da847711e4d2d489f2ca` |
| [README.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/README.md) | `0147375e89cfc8b8b64b789219c2ffc9a62d0234` |
| [plugins/oh-my-codex/.codex-plugin/plugin.json](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/plugins/oh-my-codex/.codex-plugin/plugin.json) | `0bc054064d3661159e83296e8570447b2a9e4a96` |
| [docs/plugin-bundle-ssot.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/plugin-bundle-ssot.md) | `4808ac175374723b800e921e0c8301d292df59a7` |
| [docs/shared/agent-tiers.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/shared/agent-tiers.md) | `904109db25665d3e60729037eba456aca582e6cf` |
| [docs/skills.html](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/skills.html) | `0145a40135d2af3058c957d899ba00aff5df0a8a` |
| [docs/agents.html](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/agents.html) | `cf50072cc8ec8386776620e5ee667477a758457f` |
| [docs/codex-native-hooks.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/codex-native-hooks.md) | `5ba888b21296242037d349336791f776421fc643` |
| [LICENSE](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/LICENSE) | `7811793de922d0f0aa8519a6dbdc6b4b52a57f84` |
| [src/cli/omx.ts](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/src/cli/omx.ts) | `3b6c8878fe81375134073c1e167c077b2428dff4` |
| [docs/mission.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/mission.md) | `c7edbad288587d82aad4e5270a7da37afb276104` |
| [docs/reference/omx-config-schema-routing.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/reference/omx-config-schema-routing.md) | `9469264090b4ef212c452c177fd02d3a4e75e990` |
| [docs/openclaw-integration.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/openclaw-integration.md) | `ae769c6ce1802be6205219b2a2b61c1a1f4cffeb` |
| [docs/wiki-feature.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/wiki-feature.md) | `972706b1deadf2779f7699f40693884d86e668b3` |
| [docs/session-usage.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/session-usage.md) | `11516680e5973e280e2f4efc4e2b7b620adb408d` |
| [docs/ultragoal.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/docs/ultragoal.md) | `6027e7718aa5541d42b03d68f0a845346bad6978` |
| [skills/autopilot/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/autopilot/SKILL.md) | `458cdc51c8ade8da86e41780be469c665c21ea63` |
| [skills/team/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/team/SKILL.md) | `6f387c9141112fd16d69d63753bab2de2533077f` |
| [skills/ultraqa/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/ultraqa/SKILL.md) | `796eb83f150003f01281e163aefdcf4d05bf6032` |
| [skills/autoresearch/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/autoresearch/SKILL.md) | `4b2e9977e4c20e5e919dad2edef54b3a88cea960` |
| [skills/performance-goal/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/performance-goal/SKILL.md) | `dff5c03144fded98d26cb0523bc695a3e6f6141f` |
| [skills/ultragoal/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/ultragoal/SKILL.md) | `c680bb89f36d57f1b6349314872be2cbbaa806b1` |
| [skills/plan/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/plan/SKILL.md) | `87c3d195126f9bba82b2c9f7ba4b61d80f8d7754` |
| [skills/ralplan/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/ralplan/SKILL.md) | `7efd660560066917c61c93c94f6929796df5909b` |
| [skills/deep-interview/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/deep-interview/SKILL.md) | `bf1bf6404026cdf507197924d68cce0844b6c11b` |
| [skills/best-practice-research/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/best-practice-research/SKILL.md) | `f52ec051695b17eb23f550f6bc6f17a02c563e3e` |
| [skills/analyze/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/analyze/SKILL.md) | `bd2d7bca601aeba5f2f4ca5dd06f73a47772cc74` |
| [skills/ai-slop-cleaner/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/ai-slop-cleaner/SKILL.md) | `fa437d2556693436217ab6185ef4457307b8f744` |
| [skills/code-review/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/code-review/SKILL.md) | `c1ec6f91cf01d281b92554c8eafcb58d262c3f4b` |
| [skills/visual-ralph/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/visual-ralph/SKILL.md) | `c0da9fc5395c5a4d83052b90d969f9268c0b425f` |
| [skills/design/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/design/SKILL.md) | `81b2ee4faa82e9249bfd490629a1234210c9ebb0` |
| [skills/git-master/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/git-master/SKILL.md) | `570d6c0ffbaf7766c59a5fdab33a0bf36c68a6a9` |
| [skills/ask/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/ask/SKILL.md) | `c3c1b860b1037696cc9adab1358e2cef11ae57ed` |
| [skills/cancel/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/cancel/SKILL.md) | `441a311e072c1ad595a86ca886c31785c712b86e` |
| [skills/doctor/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/doctor/SKILL.md) | `decb8937d4125f39a896165465a8043df7e43439` |
| [skills/wiki/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/wiki/SKILL.md) | `4009687a7b5e82ab047e663e84e2431952ffc19a` |
| [skills/skill/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/skill/SKILL.md) | `1d6d17abbae62599bb8634717338773b4e0f62ad` |
| [skills/hud/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/hud/SKILL.md) | `88d0b91d987fca673555d33b0df1210fca170fbf` |
| [skills/omx-setup/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/omx-setup/SKILL.md) | `5784eef168e038d514fcbea491094159094a2a31` |
| [skills/configure-notifications/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/configure-notifications/SKILL.md) | `39f9d90f33004b870b095ce9a0f4b3d694f4b7da` |
| [skills/worker/SKILL.md](https://github.com/Yeachan-Heo/oh-my-codex/blob/main/skills/worker/SKILL.md) | `a37e9f92cfaa39a2a9cf2333aff1e37ee35b9aed` |

The upstream MIT license permits reuse subject to copyright and permission notice requirements; preserve notices for any substantial reused code. This package deliberately contains specifications rather than upstream source files. Use new independent branding; verify naming and third-party notices before release.

## Open verification items
- Exact current Droid binary, SDK npm version, Node range and API methods; actual plugin install and cache behavior; role tools and model IDs, experimental flag support.
- Native Task behavior for known installed version and SDK result/report ordering; Stop/SubagentStop bounded continuation and cancellation; Windows paths, subprocess handling, Git worktree behavior.
- SDK credential handling and available capabilities under target account/organization; Workstreams requires opt-in and may be unavailable. No assumption that custom BYOK model is valid on another machine.
- Current OMX commit and expanded operator command inventory beyond docs/source catalogs; upstream delta audit before feature freeze. No Codex-specific private API claim.
- Cost/latency targets benchmarked only after prototype; no exact estimate guaranteed. All backlog items pending; planned tests not run.
