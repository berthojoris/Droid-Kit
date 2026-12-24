# T027 — Analyze evidence

Status: verified. Owner: leader. Dependency: T017.

## Acceptance

| Criterion | Result | Evidence |
| --- | --- | --- |
| Analysis is read-only | Pass | The report states its read-only boundary; the source sentinel stayed byte-identical; only `.omd/analysis/<analysisId>/analysis.json` and `report.md` were written |
| Findings are ranked | Pass | `flow.txt` records three findings in rank order 1, 2, 3; a rank gap is rejected as `invalid-input` |
| Evidence is tied to file and line | Pass | The report cites `src/divide.ts:1-3`; the store re-reads those exact lines and rejects a wrong excerpt or out-of-range line |
| Evidence, inference and unknown are labelled | Pass | `flow.txt` records `labels=evidence,inference,unknown`; every finding has a confidence |
| Inference cannot masquerade as fact | Pass | An inference requires a basis and evidence; an inference without a basis is rejected; evidence findings cannot carry an inference basis |
| Unknowns are explicit | Pass | The unknown finding and its next probe render under the ranked findings; top-level unknowns render separately when supplied |
| Evidence references resolve | Pass | A missing evidence id is rejected; unused evidence is rejected; evidence ids and citations are unique |
| Source drift invalidates the report | Pass | After saving, changing the cited source line makes `load` raise `state-invalid` |
| Tampering is detected | Pass | A changed `report.md`, a changed record statement and a missing project root are rejected; the record binds the exact Markdown render and digest |
| Paths stay inside the repository | Pass | `../outside` scope/evidence is rejected at validation; a source symlink and an `.omd/analysis` junction are rejected before any outside write |
| The report cannot authorize edits | Pass | The report is diagnostic evidence only and exposes no execution or permission field |

## Behavior

- `createAnalysis` validates the question, scope, evidence ranges, ranked findings, labels, confidence and unknowns, then renders deterministic Markdown and hashes the exact bytes.
- `NodeAnalysisStore.save` resolves each cited path under the project root, rejects a symlink or oversized file, reads the file only, and checks that the excerpt equals the cited line range. It writes the report and record atomically and refuses an existing analysis id.
- `NodeAnalysisStore.load` verifies the record schema, analysis id, Markdown hash and a fresh render, then re-reads every evidence line. A source edit after recording invalidates the report instead of returning stale evidence.
- Evidence findings name facts directly shown by the cited lines. Inference findings add an explicit basis. Unknown findings carry an unresolved question and an optional next probe.
- The store never writes a source file, never runs a command and never turns an analysis into an implementation instruction.

## Artifacts

| File | SHA-256 |
| --- | --- |
| `flow.txt` | `eb214a96b3584ebc522c337b740ce3f0e4aa2a8859614a3b2522b2afcdd163d5` |
| `sample-report.md` | `2480881d3d5b49e33ea6f66831b81e0846d111203e324d127131a8e0fe90644d` |
| `sample-analysis.json` | `388caffbea7bbd45d40ba4aee35b16b9893857e8551825f5af92651f1e7fc1e5` |

`flow.txt` records the exact report digest `2480881d3d5b49e33ea6f66831b81e0846d111203e324d127131a8e0fe90644d`, the unchanged sentinel digest `7978d33938aa2c134c68896bd1c81afd4fedeecbbeafe4cabc4aa58d9b6d931c`, the three labels, the evidence reference, source-change invalidation and the rejected wrong-excerpt, missing-basis and path-traversal cases.

## Gates

Run on Windows 11 with Node 24.19.0, pnpm 11.24.0 and Droid 1.41.0:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0, 53 files / 583 tests
pnpm build          exit 0, 28 plugin files, no drift
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

The analysis suite is `packages/core/test/analyze/analyze.test.ts` with 8 tests.

## Limitations

- Core API only. `/omd-analyze`, model-driven repository exploration and `omd` wiring remain T046. The caller supplies the evidence and findings; this module verifies and persists them.
- Evidence verification covers the cited line range and exact excerpt. A source edit elsewhere in the same file does not invalidate the report because no whole-file digest is stored.
- The module does not run searches, inspect dependencies or infer semantics. It preserves the caller's evidence, inference and unknown labels without proving a causal chain.
- Causal status such as established/probable/unresolved is not modelled in T027; the report exposes confidence and explicit unknowns only.
- Only Windows 11 executed. Linux and macOS remain unverified.
