# TECHSTACK — implementation contract
All version selections below are proposed baselines, not installed measurements. Pin exact compatible versions after T001, maintain lockfile and compatibility manifest. Prefer LTS Node.js 24 (verify supported range); test Node 22 only if dependencies support. SDK docs show 0.12 series at snapshot; pin tested release, do not assume newer API stability.

| Layer | Selection | Reason/constraint |
|---|---|---|
| Runtime | Node.js LTS, ESM | Windows/Linux/macOS, no shell assumptions |
| Language | TypeScript strict | Typed events/adapters, tsconfig NodeNext; compile to JS before distribution |
| Package management | pnpm workspace + frozen lockfile | reproducibility; package npm tarball must contain dist |
| Build | tsup or plain tsc (ADR spike) | ESM bundles, avoid native deps; preserve SDK dynamic loading |
| Validation | Zod | schema migrations, boundary validation |
| Test | Vitest, fast-check optional | fake clock, injected SDK, state property tests |
| Visual | Playwright, pixelmatch/pngjs optional | deterministic screenshots; opt-in browser installation |
| State | durable JSON snapshot + JSONL journal | local, event replay, versioning; single writer |
| Auth | native Droid login / explicitly authorized SDK key | no raw credential storage or extraction |
| Integration | @factory/droid-sdk + supported droid exec JSON / JSON-RPC fallback | typed SDK facade; exact SDK API verified on spike |
| Plugin | .factory-plugin/plugin.json; skills/ droids/ hooks/ mcp.json | use native discovery; no fake Codex layout |
| MCP | official MCP SDK (optional local stdio) | narrowly scoped state/query tools; no unsafe shell passthrough |
| TUI | read-only CLI first, optional Ink | no tmux dependency |
| Git | git worktree, argv subprocess | deterministic per-worker isolation |
| Quality | ESLint, Prettier, tsc, Vitest, CI | use compatible pinned tool versions |
| Release | GitHub Actions, npm + Factory marketplace repo | signed provenance/checksum where supported; release gates |
| Supported OS | Windows 11 native + Git for Windows, Linux, macOS | paths, Unicode and shell behavior validated |

## Workspace layout
```
droidkit/
  AGENTS.md   TECHSTACK.md   PRD.md   PLAN.md   TASK.md
  packages/core/          # domain state, scheduler, policies
  packages/droid-adapter/ # SDK and exec adapters
  packages/cli/           # dk operator CLI
  packages/mcp/           # optional narrow interface
  plugins/droidkit/    # distributable plugin root
    .factory-plugin/plugin.json
    skills/  droids/  hooks/  output-styles/  mcp.json  dist/
  templates/              # source-of-truth catalog + guides
  tests/fixtures/ tests/contract/ tests/e2e/
  docs/ scripts/ .github/workflows/
```
Build plugin bundle from one source of truth; publish compiled scripts and validate manifest, not TypeScript source executed on user machines. Native plugin only needs Node, installed Droid, Git for isolation; companion CLI optional install if bundled runtime is sufficient. Runtime paths via documented plugin root variable, not cwd or generated cache guesses.

## Model strategy
Three native complexity buckets (light/medium/heavy); role override allowed only actual ID from Droid discovery. Root model choice is orchestration; not assumed to apply to every pinned worker. Proposed role mapping:
- Light: explore; read-only fast lookups.
- Medium: executor, team-executor, debugger, writer, test-engineer, designer, dependency-expert, code-simplifier, git-master.
- Heavy: planner, architect, critic, analyst, verifier, code-reviewer, researcher; vision uses image-capable discovered model, independent of tier.
- Default all inherit; explicit role policy (including GPT-6.2 Sol for coding/review if offered) > explicit DroidKit tier > inherited Droid model. Org constraints win. Missing pinned model blocks with clear report unless explicit permitted fallback. Never silently downgrade reasoning; native droid frontmatter reasoningEffort supported range checked separately from global settings.
- Verify BYOK custom IDs via native Droid; never assemble guessing custom:<name>. No direct provider calls in core. Advisor integration opt-in for user-installed external CLI; not prerequisite for DroidKit.

## Proposed scripts
`pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm verify:plugin`, `pnpm test:contract`, `pnpm test:e2e:mock`, `pnpm test:e2e:live` (credential+cost opt-in), `pnpm pack`. These scripts must be implemented and documented; none are claimed to exist today.
