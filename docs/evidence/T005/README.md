# T005 source and license baseline

Pinned on 2026-12-24.

## Pin

| Item | Value |
|---|---|
| Repository | https://github.com/Yeachan-Heo/oh-my-codex |
| Tag | `v0.28.5` |
| Annotated tag object | `be0d79379fb8eef807d916304305e58dfc01bf45` |
| Peeled commit | `6861cc7278851997c0d58f3fd095b3b81e3480d2` |
| Main ref at capture | `6861cc7278851997c0d58f3fd095b3b81e3480d2` |
| Catalog schema | 1 |
| Catalog version | `2026.02.28.1` |
| Skills | 33 |
| Agents | 30 |
| License | MIT, Copyright (c) 2026 Yeachan-Heo |

## Verification

- `git ls-remote` resolved the tag and main ref; both peeled to the same commit at capture time.
- Downloaded and hashed `LICENSE`, `package.json`, `templates/catalog-manifest.json`, and `plugins/oh-my-codex/.codex-plugin/plugin.json`; values are in `baseline-manifest.json`.
- The catalog names were compared with `docs/PARITY_MATRIX.md`: 33/33 skills and 30/30 roles match, with zero differences. See `catalog-diff.txt`.
- No upstream source code is vendored. The repository contains original specifications and fixtures.

## Added files

- `LICENSE`: MIT for this project, holder `Oh My Droid contributors` (replaceable by the owner).
- `NOTICE`: independence statement, compatibility baseline, and third-party notice pointer.
- `docs/evidence/T005/license-inventory.md`: upstream MIT text and dependency license inventory.

## Limitations

- Name-level catalog parity is proven; behavioral parity is not.
- The file blob SHAs listed in `docs/SOURCES.md` were captured from the upstream main branch before this pin. They remain research references; the pinned tag hashes above are authoritative for T005.
- The full dependency license audit is deferred to T006 and T061 when the workspace and release artifact exist.
