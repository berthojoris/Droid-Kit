# T026 — Best-practice research evidence

Status: verified. Owner: leader. Dependency: T017, T024.

## Acceptance

| Criterion | Result | Evidence |
| --- | --- | --- |
| Official or upstream evidence is required | Pass | A source classified only as `third-party-summary` is rejected; every record needs at least one primary source |
| Citations resolve and support recommendations | Pass | Unresolved citations are rejected; every finding and the recommendation must cite a primary source; every supplied source must be cited |
| Source quality is explicit | Pass | Sources are classified as official docs, upstream source, release notes, standard, maintainer guidance or supplemental; third-party summaries cannot support a claim alone |
| Dated evidence is recorded | Pass | Each source records access date, optional publication date and content SHA-256; publication cannot follow access or research creation |
| Stale and undated evidence is flagged | Pass | `flow.txt` records a stale source, an undated source, and the freshness flags in the artifact; the Markdown marks each source's date status |
| The answer is bounded | Pass | At most 8 sources, 12 findings and 8 limits; duplicate source ids, URLs, finding ids and citations are rejected |
| Malicious external text is treated as data | Pass | `<script>` and instruction-like text are escaped in the Markdown; an extra `instructions` field is rejected; the handoff remains fixed and false |
| Handoff is lifecycle evidence | Pass | `handoff.target` is `plan` or `ralplan`, `executionAuthorized` is `false`, and `evidenceSha256` equals the exact research Markdown hash |
| The artifact is immutable and tamper-evident | Pass | Saving an existing research id raises `record-exists`; loading verifies the hash and a fresh render, so a changed source title in the record is rejected |
| Planning consumes evidence without implementation | Pass | Research writes only `.omd/research/<researchId>/research.json` and `research.md`; no execution or source edits are exposed |
| Path and symlink defenses hold | Pass | A missing project root is not created; a `.omd/research` junction outside the project is rejected before any outside write |
| No source edits | Pass | The source sentinel stayed byte-identical; only `research.json` and `research.md` were created |

## Behavior

- `createResearch` is pure. It validates bounded input, resolves citations, computes dated freshness, renders deterministic Markdown and binds the handoff to the Markdown digest.
- The source record carries a caller-supplied `contentSha256`. This layer does not fetch URLs; a caller must record the digest from the bytes it actually inspected.
- The renderer escapes source titles, versions, excerpts, findings and repository context. Source text is quoted as untrusted evidence and cannot set a target, verdict or authorization flag.
- The store writes `research.md` and then `research.json` atomically, refuses to overwrite a research id, rejects symlink/junction redirection and verifies the exact Markdown render on load.
- Research hands off to `plan` or `ralplan` as planning input. It does not execute a plan, modify source or grant host permission.

## Artifacts

| File | SHA-256 |
| --- | --- |
| `flow.txt` | `f87ee33cdddd4270dd28874d3e9b8948754e9baeae6164618ea81e4b6c74ddfb` |
| `sample-research.md` | `b3aebd4aefe637820989d7b6a68e9993ded11463b16f3b7a7cb83331690139b6` |
| `sample-research.json` | `646c40667a65229f316d62f60bab88c9909cc0b63e91dc76512a5c80447bfb27` |

`flow.txt` records the exact Markdown digest `b3aebd4aefe637820989d7b6a68e9993ded11463b16f3b7a7cb83331690139b6`, the same handoff evidence hash, the source content digest, the unchanged sentinel digest `b22c388de6042a934eb649ac8e216b88702321453f29cc59a902830076d4fadc`, stale and undated flags, malicious-text escaping and the rejected unresolved/third-party-only cases.

## Gates

Run on Windows 11 with Node 24.19.0, pnpm 11.24.0 and Droid 1.41.0:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0, 52 files / 575 tests
pnpm build          exit 0, 28 plugin files, no drift
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

The research suite is `packages/core/test/research/research.test.ts` with 9 tests.

## Limitations

- Core API only. `/omd-best-practice-research`, model-driven source gathering and `omd` wiring remain T046. T028 owns end-to-end plan-card consumption.
- No URL fetch is performed. `contentSha256` is a caller assertion, and the engine cannot prove that the URL served those bytes or that a site is official. A remote-content adapter must add network policy, timeouts and snapshot evidence separately.
- Source classification is caller-provided. The engine enforces primary versus supplemental semantics but does not verify publishers or detect mislabeled sources.
- Freshness is age-based. The engine does not detect semantic conflicts, silently changed pages or undocumented behavior; callers record limitations explicitly.
- The artifact stores bounded source metadata and an optional excerpt, not full remote snapshots. A later research auditor needs the caller's retained source bytes to recheck the digest.
- Only Windows 11 executed. Linux and macOS remain unverified.
