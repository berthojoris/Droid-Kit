# License inventory

Verified 2026-12-24 against oh-my-codex v0.28.5.

## Upstream baseline

- Repository: https://github.com/Yeachan-Heo/oh-my-codex
- Tag: `v0.28.5` (annotated tag object `be0d79379fb8eef807d916304305e58dfc01bf45`, peeled commit `6861cc7278851997c0d58f3fd095b3b81e3480d2`)
- License: MIT
- Copyright: Copyright (c) 2026 Yeachan-Heo
- Files verified: `LICENSE`, `package.json`, `templates/catalog-manifest.json`, `plugins/oh-my-codex/.codex-plugin/plugin.json`
- SHA-256 values: `baseline-manifest.json`
- Upstream source vendored in this repository: no

The upstream MIT text, retained for attribution:

```text
MIT License

Copyright (c) 2026 Yeachan-Heo

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## This project

- License: MIT, see `LICENSE`
- Copyright holder: `Oh My Droid contributors` (the repository owner may replace this placeholder holder before release)
- Attribution notice: `NOTICE`

## Dependencies

No upstream source is vendored. Planned runtime dependencies are installed from their published packages and keep their own licenses:

| Package | Version observed | License |
|---|---|---|
| `@factory/droid-sdk` | 0.12.0 | Apache-2.0 (declared in the package manifest) |
| `typescript` | 7.1.2 | Apache-2.0 |
| `@types/node` | 26.6.12 | MIT |

The dependency set will be re-audited when the pnpm workspace is created in T006, and `pnpm licenses` output will be attached to the release evidence in T061.
