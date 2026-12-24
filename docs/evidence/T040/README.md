# T040 — Design skill

Status: **VERIFIED for the native design governance skill, canonical DESIGN.md and structural validator.** Visual reference approval, rendering, screenshot comparison and semantic visual checks remain T041.

## Scope

- `DESIGN.md`: repository-owned product, interaction and accessibility contract.
- `packages/core/src/design/types.ts`: the 14 canonical H2 section definitions, statuses, issue codes and validation shapes.
- `packages/core/src/design/document.ts`: Markdown parser, structural validator, typed failure, template renderer and status extraction.
- `packages/core/src/design/errors.ts`: typed `DesignError` with coded issues and no document prose.
- `packages/core/src/design/skill.ts`: original `omd-design-contract` skill and `/omd-design` command text.
- `packages/core/src/design/index.ts` and `packages/core/src/index.ts`: public exports.
- `packages/core/src/plugin/bundle.ts`: generated skill and command surfaces.
- `packages/core/test/design/design.test.ts`: 15 design tests.
- `packages/core/test/plugin/bundle.test.ts` and `tests/e2e/plugin-bundle.test.ts`: generated bundle paths, distinct names, no TypeScript runtime and manifest checks.
- `docs/CLI_AND_CONFIG.md`, `docs/WORKFLOWS.md`, `docs/ARCHITECTURE.md`, `docs/PARITY_MATRIX.md`, `README.md` and `TASK.md`: contract, built status and evidence.

## Contract

1. The canonical root document starts with `# Design` and contains the required H2 sections: Source of truth, Brand, Product goals, Personas and jobs, Information architecture, Design principles, Visual language, Components, Accessibility, Responsive behavior, Interaction states, Content voice, Implementation constraints and Open questions. An optional ATX closing sequence and up to three leading spaces are accepted.
2. Source of truth contains a status line in the form `Status: Draft`, `Status: Active` or `Status: Needs refresh`. The root document is `Active`; the rendered template is `Draft`.
3. The validator reports coded issues for a missing or invalid H1, headings before the title, multiple titles, missing/duplicate required sections, empty required sections, an absent/conflicting status, NUL bytes and documents over 200,000 UTF-8 bytes. It does not report whether the prose is correct, complete or accessible.
4. Fenced code and HTML comment regions cannot create headings, required sections or status values. Their content remains part of a section body, so a section that contains only a code example is not treated as empty.
5. Unknown H2 sections are allowed so repositories can document additional concerns. Required section order is authoritative only for the canonical document; the validator checks presence, not an exact total.
6. `assertValidDesignDocument` throws `DesignError` with `code: "invalid-input"` and the coded issue list. Issue messages use canonical section titles, not arbitrary document prose.
7. The generated bundle ships `skills/omd-design-contract/SKILL.md` and `commands/omd-design.md`. Their names are distinct from the role, droid and style surfaces, and the command loads the skill by name. The skill limits edits to the root DESIGN.md, requires local evidence, and provides interaction/accessibility guidance for keyboard operation, focus, contrast, semantics, reflow, motion, states, content voice and honest verification.
8. The skill is user-invocable; `allowed-tools` is Droid metadata and not a security boundary. The host remains responsible for permission prompts and file access.

## Acceptance evidence

| Acceptance | Evidence |
|---|---|
| Canonical design document exists and is owned by the repository | `validates the repository-owned canonical design document`; the root file uses the active status and all 14 sections |
| Required design sections are stable | `keeps canonical section ids and titles unique and stable` |
| A fresh project gets a complete draft skeleton | `renders a complete draft skeleton that the validator accepts` |
| CRLF, BOM and CommonMark heading forms are handled | `normalizes CRLF and a UTF-8 BOM without changing the contract`; `accepts CommonMark heading indentation and optional closing hashes` |
| Fenced code cannot satisfy the structural contract | `ignores headings and status lookalikes inside fenced code`; `preserves fenced section content while ignoring its heading lookalikes` |
| Commented-out content cannot make a rendered-empty document valid | `ignores headings and status lines inside HTML comments` checks a fully commented document and a commented lookalike |
| Extra sections do not weaken the required contract | `allows an extra H2 section without weakening the required contract` covers a non-empty and an empty optional section |
| Missing/duplicate sections are rejected | `rejects duplicate required sections and required-section omissions` |
| Title/status/empty-section errors are coded | `reports title, status and empty-section problems with stable codes` |
| Oversized and NUL documents fail closed | `rejects oversized and NUL-containing documents` |
| Typed errors do not echo prose | `throws a typed error with coded issues and no document contents` |
| The skill and command are generated and original | `generates an original, actionable native design skill and command`; `ships the design contract skill and command without borrowed identity` |
| The generated bundle has distinct native surfaces | `keeps the role, droid, command and style surfaces discoverable`; packaged E2E `has a valid manifest and no case-insensitive surface collisions` |
| Interaction/accessibility guidance is present | the skill names WCAG 2.2 AA, keyboard/focus, contrast, semantics, reflow, reduced motion, states and content rules |

## Gates

- Targeted design + bundle + packaged-plugin tests: 3 files, 28 tests passed, exit 0 (`15` design, `7` bundle, `6` packaged E2E) on Windows 11 and on Ubuntu 24.04 WSL2 at commit `780addc`.
- Full Windows 11 suite: 71 files passed, 1 file with 7 opt-in Git tests skipped; 894 tests passed, 7 skipped, exit 0.
- Full Ubuntu suite: `vitest run --maxWorkers=4` → 71 files passed, 1 file with 7 opt-in Git tests skipped; 894 tests passed, 7 skipped, exit 0. A first uncapped run spawned 72 workers and hit the 10-second timeout in the pre-existing `command-validator` ENOENT case; that case passed alone in 1.46s and in the capped run in 1.64s. The uncapped run is recorded here as an environment/load failure, not a product result.
- `format:check`, `lint`, `typecheck`, `build`, `check:plugin` and `verify:plugin` exit 0 on both platforms; `build` generates 30 plugin files and `check:plugin` confirms the bundle is current.
- Windows 11 and Ubuntu 24.04 WSL2 were executed for this receipt. macOS behavior is not claimed by T040; the T059 matrix records the cross-platform state.

## Independent review

A focused read-only review inspected the parser, skill, generated bundle, root DESIGN.md and tests, and independently ran the targeted suite, typecheck, lint, format check and bundle check. It found three P2 and two P3 issues; all were fixed:

1. **P2 — evidence path absent while TASK claimed VERIFIED.** Added this evidence bundle and the TASK receipt before completion.
2. **P2 — CommonMark-valid headings were rejected.** The parser now accepts 0–3 leading spaces and strips optional ATX closing hashes before matching canonical titles. Regression: `accepts CommonMark heading indentation and optional closing hashes`.
3. **P2 — commented-out sections validated as rendered content.** The parser now tracks HTML comment regions and ignores their headings/status for structure. A fully commented document fails; a visible document with a commented lookalike passes. Regression: `ignores headings and status lines inside HTML comments`.
4. **P3 — the canonical test pinned the exact section total while the parser allows optional sections.** The assertion now checks the required canonical ids as an ordered subsequence. Regression coverage also allows an empty optional section.
5. **P3 — DESIGN.md presented planned surfaces as current.** The information architecture now marks `/omd-plan` and the `setup`/`doctor` CLI as planned and names only implemented control surfaces.

The review also noted lower-confidence risks. Empty-section enforcement was limited to required sections so optional sections remain useful; issue messages now use canonical titles rather than arbitrary headings; and the generated-surface tests still derive names from bundle paths rather than skill frontmatter, which is acceptable because the bundle generator validates paths and the skill content test pins the frontmatter name. The historical `docs/evidence/T018/` counts (28 files, 21 surface names) describe that earlier commit and are not current-bundle evidence.

## Boundaries and limitations

- The validator proves structure only. It cannot prove that a design decision is good, that every component or user state was discovered, or that the accessibility target is met in a rendered interface.
- No browser, screenshot, reference approval, pixel diff, semantic layout check, design-token extraction or visual budget is exercised. Those are T041 Visual Ralph work.
- The generated `/omd-design` command and skill are validated in the bundled plugin, but no live Droid profile installation or interactive invocation is claimed. Live plugin discovery/install remains T018/T061 scope.
- The skill may write only DESIGN.md by instruction, but `allowed-tools` metadata is not enforcement. Droid's host permission model remains authoritative.
- Windows 11 and Ubuntu 24.04 WSL2 executed the suite. macOS path and browser behavior is not claimed by T040; T059 tracks the platform matrix.
