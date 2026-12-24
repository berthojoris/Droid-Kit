# Design

## Source of truth

- Status: Active
- Last reviewed: 2026-12-25
- Product surfaces: native Droid plugin skills, commands and role droids; the `omd` operator CLI; generated plugin metadata; project-local workflow state and evidence; engineering documentation.
- Evidence reviewed: `AGENTS.md`, `PRD.md`, `PLAN.md`, `TASK.md`, `docs/ARCHITECTURE.md`, `docs/CLI_AND_CONFIG.md`, `docs/WORKFLOWS.md`, `docs/DROID_CAPABILITIES.md`, `plugins/oh-my-droid/README.md`, the generated bundle tests and the operator CLI tests.
- Ownership: the repository maintainers own this contract. It describes Oh My Droid only and does not claim affiliation with, or copy the design system of, another product.

This is the durable design source of truth for product and interface decisions. A change that conflicts with it must update the contract or record an owned open question before implementation. It is governance evidence, not a host permission or a substitute for an approved visual reference.

## Brand

Oh My Droid is an independent, evidence-first workflow layer for Factory Droid. Its personality is precise, calm, technical and candid. It should feel like a careful operator handing over verified work, not an all-knowing assistant.

Trust signals:

- State what was observed, what was inferred and what remains unknown.
- Show command output, exit status and evidence paths instead of claiming success.
- Keep destructive or outward-facing actions behind explicit authorization.
- Name blockers and limits in the same place as successful results.

Avoid: official-sounding affiliation claims, magic language, fabricated confidence, decorative severity, bot signatures, noisy celebration, and visual hierarchy that makes an unverified result look green.

## Product goals

Goals:

- Make durable, multi-step Droid workflows observable from a terminal.
- Preserve local ownership of state, evidence and design decisions.
- Let a user move from intent to a reviewed plan, bounded execution and inspectable evidence without relying on private host APIs.
- Keep every report useful to both a human operator and an automation client.

Non-goals:

- Recreating the visual identity or undocumented behavior of another workflow product.
- Replacing Droid's native permission controls, authentication or model configuration.
- Turning the CLI into a full-screen application before the state and evidence surfaces are stable.
- Presenting a mocked adapter, a dry run or an unexecuted live path as a completed integration.

Success signals:

- A user can identify the current state, blocker and safe next action from a single command.
- JSON consumers can branch on documented statuses without parsing prose.
- A design change can be traced to this document, a reference and a reproducible check.

## Personas and jobs

Maintainers and plugin authors need to extend workflows without inventing a second state model, permission model or visual language.

Operators need to launch a bounded workflow, recognize progress, interrupt safely, resume only when allowed, and inspect evidence after failure.

Reviewers and verifiers need to compare a claimed result with the actual diff, command output and revision-bound receipt.

Automation authors need stable command names, JSON shapes, exit codes and explicit unknown states so they can integrate without screen-scraping.

Teams working in multiple terminals need output that stays legible at typical widths, across Windows, Linux and macOS, without depending on color or a specific shell.

## Information architecture

The public information flow follows the lifecycle rather than an application menu:

1. Activate intent through a shipped prefixed command such as `/omd-design`. Planned workflow commands such as `/omd-plan` remain proposals until their owning task ships; see `docs/CLI_AND_CONFIG.md`.
2. Inspect or control implemented lifecycle state through the `omd` CLI: `status`, `cancel`, `resume`, goal status, team status, mission plan/control and the plan card. The `setup` and `doctor` CLI surfaces are planned, not present.
3. Read the result as human text by default, or as stable JSON when the command supports `--json`.
4. Inspect durable artifacts under project-local `.omd/` state and task evidence directories.
5. Consume engineering contracts in `DESIGN.md`, `docs/WORKFLOWS.md` and `docs/CLI_AND_CONFIG.md`.

Native role droids are internal work surfaces. The user sees the workflow command, the leader's summary and the evidence, not a simulated team room. Optional future surfaces such as the HUD must read the same state rather than introducing a parallel status model.

## Design principles

**Evidence before presentation.** A visual success state is never the source of truth. Complete, failed, blocked and unknown states must be distinguishable in text and data.

**Bounded by default.** Prefer a clear stop, a documented exit code and a safe next action over an infinite spinner, an automatic retry or an unbounded background process.

**Progressive disclosure.** The first line answers what happened. Details, paths and remediation follow. JSON is available for machines rather than forced on people.

**Local and portable.** Plain text, standard streams, UTF-8, path safety and explicit platform behavior come before terminal-specific decoration.

**No borrowed identity.** Use original language and assets. A reference informs implementation only after the user approves its scope; it never grants permission to clone a proprietary interface.

**Reversible control.** Cancel, dry-run, status and inspect operations stay available when a workflow is blocked. Irreversible or outward-facing steps require explicit authorization.

## Visual language

The current visual language is the terminal itself:

- Color: monochrome by default. If color is added, it is semantic, never the sole signal, and has a plain-text fallback. Do not assume ANSI support, truecolor or a dark background.
- Typography: use the terminal's monospace face. Prefer short paragraphs, labeled values and aligned tables. Avoid box-drawing art that breaks when copied or when a font lacks glyphs.
- Spacing: one blank line between logical blocks; no dense walls of status text. Indentation communicates nesting only when it survives wrapping.
- Shape and elevation: not applicable to plain terminal output. Future graphical surfaces must define tokens before use.
- Iconography and imagery: no icon dependency in the CLI. Native commands and plain words carry meaning. Images belong to explicit design or visual-reference work, not to status reporting.
- Motion: none by default. Any future animation must be optional, respect reduced motion, and never delay access to the final state.

The written word is the primary visual material. Tight, literal labels such as `status: blocked`, `exit: 3` and `evidence: docs/evidence/T040/` are preferred to metaphor.

## Components

| Component | Responsibility | States and ownership |
| --- | --- | --- |
| Native skill card | Explains when a workflow applies, its boundaries and the artifact it owns | Generated from the canonical catalog; content is user-invocable and original |
| Role droid | Provides a bounded role, tool policy and return contract | Read-only or scoped-write; inherited model tier unless configured |
| Command surface | Resolves a prefixed command and its arguments | Help, accepted, rejected, ambiguous and unavailable states |
| Operator CLI | Reports or controls persisted lifecycle state | Human text and JSON variants; never mutates during a read-only status |
| Status receipt | Shows run, goal, mission or task state with freshness and evidence | Pending, running, completed, failed, blocked, cancelled, unknown and stale |
| JSON error envelope | Gives automation a stable code and message | Error output on stderr; no secrets or prompt bodies |
| Evidence record | Binds a result to an exact input, revision or command | Pass, fail, unknown, blocked and stale; owned by the workflow that created it |
| Design contract | Records the product, interaction and accessibility decisions | Draft, active and needs-refresh; maintained in this file |

New variants must reuse these concepts. A component that has no settled state or evidence contract belongs in Open questions, not in the interface.

## Accessibility

Target WCAG 2.2 AA for any future graphical surface, including a HUD, documentation site, marketplace card or rendered report. Record a stricter repository or organizational requirement when one applies.

- Keyboard: every interactive control must be reachable and operable without a pointer. Focus order follows visual order. Provide a visible focus indicator, an escape from overlays, and focus restoration to the invoking control.
- Semantics: prefer native controls and labels. Headings describe structure, not styling. Status changes and errors must be available to assistive technology as text, not only through color, motion or an icon.
- Contrast and color: normal text at least 4.5:1, large text and meaningful boundaries at least 3:1. Never use color alone to distinguish pass from fail. Check forced-colors and high-contrast modes.
- Targets and reflow: interactive targets at least 24 by 24 CSS pixels, with 44 by 44 preferred for touch. Content must remain usable at a 320 CSS pixel viewport and 400% zoom without loss or two-dimensional page scrolling.
- Motion and sensory load: honor reduced-motion and autoplay preferences. Avoid flashing, unnecessary animation and sound. Loading feedback must not be the only evidence that work continues.
- Terminal output: keep labels adjacent to values, avoid truncated error text, do not require color, and make each line understandable when read by a screen reader or copied into a plain transcript.
- Content: use clear labels, explicit units, and errors that state what happened, why it matters and what can be done next.

Accessibility claims must name the check performed. Absence of a check is reported as unverified, not silently treated as compliant.

## Responsive behavior

The CLI is text-first and adapts by wrapping, not by hiding meaning.

- Default target: readable at 80 columns. Important outcomes and commands must survive a narrow terminal.
- Wide output: tables may use additional width up to 120 columns. JSON is the lossless option for automation and narrow consumers.
- No essential information may exist only in a column that is cut off, a horizontal scroll region or a color.
- Touch and hover are not assumptions for the CLI. Future graphical surfaces must state breakpoints, pointer behavior and touch equivalents in this document.
- Windows, Linux and macOS terminals are first-class. Do not depend on a particular shell, font, Unicode width table or ANSI capability for correctness.
- A HUD may add a responsive layout only after its state and keyboard model are documented; until then, `omd status` is the canonical read surface.

## Interaction states

Every workflow surface must make these states distinguishable in prose and, where available, in structured data:

- Loading or running: state the active phase or task and when the observation was made. Never present a heartbeat as proof that work is progressing.
- Empty: distinguish "no runs exist" from "state could not be read" and from "the operation has not started".
- Success: bind the claim to an exit status, artifact or evidence path. A zero exit from a mock does not prove a live integration.
- Failure: preserve the failing command or task identity without exposing prompt bodies or secrets, and name the safe recovery.
- Blocked: name the missing credential, permission, dependency or approval. Do not offer a retry that cannot change the outcome.
- Cancelled: state that cancellation was recorded and whether workers were actually stopped. Cancellation is not completion.
- Stale or unknown: report the last known observation and the reason freshness cannot be established.
- Dry run: label non-execution before the result. A dry run must not leave task, lock or source mutations behind.
- Disabled: explain the prerequisite rather than leaving an inert control.

Exit codes are part of the interaction contract: `0` success, `1` state or IO error, `2` invalid input, `3` blocked or not found, `4` cancelled, and `7` ambiguous or busy unless a command documents a narrower mapping. Error JSON goes to stderr; successful JSON goes to stdout.

## Content voice

Write like a precise operator:

- Lead with the outcome, then the supporting evidence, then the safe next action.
- Use active voice and concrete nouns. Prefer "mission is blocked: the SDK credential is missing" to "something went wrong".
- Use the same term for the same state everywhere. Do not alternate between "failed", "error" and "unsuccessful" for one condition.
- State uncertainty explicitly. "Not verified" is a valid result; invented confidence is not.
- Address the user directly but do not flatter, apologize repeatedly or claim feelings.
- Error text includes a stable code or category when one exists, without leaking secrets, prompt bodies or private host state.
- Avoid emoji, decorative separators and attribution footers in operational output. Markdown may use headings and tables when they improve scanning.
- Documentation uses short sections, testable claims and links to evidence. Proposals are labeled as proposals.

## Implementation constraints

- Runtime: Node 24 LTS or a compatible supported version; TypeScript strict, ESM and dependency-light plugin output.
- Boundaries: validate external input and persisted state; use atomic writes and explicit locks; keep shell execution argv-based with `shell: false`.
- Platform: Windows 11, Linux and macOS are supported targets. Do not require bash, tmux, WSL or a specific terminal for the default local runtime.
- Output: human-readable text by default; JSON must be documented, stable and free of ANSI styling. Never print secrets, tokens or raw prompt bodies.
- Plugin bundle: generated from the canonical role catalog and skill contract. Do not hand-edit generated files; update the source and regenerate them.
- Design artifacts: DESIGN.md is repository-owned. Reference approval, screenshot retention and pixel-diff evidence belong to T041 Visual Ralph, not to this contract.
- Performance: status and help paths should stay responsive without loading a model or network resource. A future HUD must remain read-only and tolerate stale state.

## Open questions

- [ ] Which HUD layout and keyboard model best fit the lifecycle states without duplicating the CLI? Owner: T051; impact: responsive and accessibility contract for a future full-screen surface.
- [ ] Which reference formats and consent records will Visual Ralph require before comparison? Owner: T041; impact: handoff format and screenshot retention.
- [ ] Which locales and translations are in scope for v1, and who validates their terminology and text expansion? Owner: T063/T066; impact: responsive layout and content voice.
- [ ] What marketplace presentation and install evidence will be required for release? Owner: T061/T062; impact: product surface, accessibility claims and documentation.
