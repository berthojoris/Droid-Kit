# T023 — Deep Interview

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).
Owner: leader.
Scope: `packages/core/src/interview/`, `packages/core/test/interview/`.

## What was implemented

- Added a pure interview engine with the three documented profiles: quick (5 rounds, threshold
  0.30), standard (12, 0.20) and deep (20, 0.15). Every persisted session records the profile,
  round cap, threshold, dimension weights and `omd-ambiguity-v1` score version.
- Added normalized clarity for intent, scope, constraints, acceptance and dependencies. Weights
  sum to one and ambiguity is `sum(weight × (1 - clarity))`, rounded to six decimals. The score is
  a heuristic, not a probability.
- Every below-threshold score still requires at least one answered question for each of the five
  dimensions. Uncovered dimensions are asked before weighted-gap follow-ups, so a small weight
  cannot silently skip a dimension.
- The engine exposes one pending question at a time. Each question names a dimension, rationale and
  prompt; the caller answers in the parent session with explicit clarity updates. Every mutation
  rejects a different `parentSessionId`.
- Normal answers may not lower clarity. The one allowed assumption revisit may lower the earlier
  estimate, records `revisitOf`, and is refused a second time.
- At the round cap the session becomes `blocked` with `ambiguity-cap`. The caller must either
  `narrow` the brief (no spec) or accept explicit assumptions; accepting moves the session to
  `ready` while preserving the high ambiguity and the accepted assumption list.
- Pause/resume preserves the pending question and score. State round-trips through
  `<projectRoot>/.omd/interviews/<uuid>/session.json`; loading requires the same parent session,
  revalidates the stored score and rejects tampered state.
- Finalization requires acceptance criteria, non-goals, assumptions and optional decisions. It
  renders a deterministic `spec.md` with the Q/A, clarity table, score version, cap decision,
  autoresearch contract and decision log. The spec digest and byte count are recorded in state;
  the spec is written before the complete session state.
- The store creates only `.omd/interviews/<uuid>/session.json` and `spec.md`. It verifies the
  directory through `realPathInside`, rejects symlink/junction redirection and never writes user
  source. No implementation step edits repository files.
- `--autoresearch` intake records an evaluator and repo-relative research artifact contract in the
  spec. It records the contract only; it does not run the evaluator or create research.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| User flow in parent | `parent-flow.txt` shows one targeted question per turn, five answers, then `ready`; the engine rejects another parent's session id and exposes exactly one pending question |
| Profiles and caps | Unit test checks quick 5/0.30, standard 12/0.20 and deep 20/0.15; the cap test reaches `blocked` at 5/5 |
| Heuristic ambiguity | `scoreClarity` values match the persisted score after every answer; weights sum to one; score version and threshold are stored per session |
| Dimensional coverage | A quick session with four 0.95-clarity dimensions remains `asking` and asks dependencies before accepting the below-threshold score |
| Revisit an earlier assumption once | A revisit replaces the pending question, carries `revisitOf`, may lower the earlier clarity, and a second revisit throws |
| Cap reached unresolved | A five-round zero-clarity session is `blocked` with `ambiguity-cap`; `narrow` keeps it blocked, accepted assumptions move it to `ready` and the spec records the cap decision |
| Pause/resume | State is persisted, loaded with the same parent, rejects answers while paused, then resumes with the pending question intact |
| Q/A and score persistence | Real temp-filesystem store round-trip; tampered ambiguity is rejected on load; a foreign parent cannot load |
| Spec artifact | `sample-spec.md` includes acceptance criteria, non-goals, assumptions, Q/A, clarity, decision log and `omd-ambiguity-v1`; the test checks digest/size and only the two expected files |
| No source edits | A sentinel `src/app.ts` stays byte-identical; the store writes only under `.omd/interviews/<uuid>/` |
| Autoresearch intake | Evaluator and research artifact appear in the spec section; no execution is claimed |

Targeted verification:

```text
pnpm exec vitest run packages/core/test/interview/interview.test.ts
Test Files  1 passed (1)
Tests       11 passed (11)
```

Evidence artifacts:

```text
parent-flow.txt   86a7598e75cddb21e328d7c68a66baf4e8963766eae322dd61c11d7d251c4c13
sample-spec.md    bc0ead055f4cd5117e1e2e72acc27d3965b9d697c3ee886dc95f62523c1eb728
```

Repository gates (T023 final):

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (49 files, 548 tests)
pnpm build          exit 0  (28 generated plugin files, no drift)
pnpm check:plugin   exit 0
pnpm verify:plugin  exit 0
```

## Limitations

- Core API only. The `/omd-deep-interview` slash command and `omd` companion CLI are not wired yet;
  T046 owns the operator CLI and the plugin command surface. The parent flow was exercised through
  a deterministic harness, not a live Droid conversation.
- The parent must inspect the repository and supply at least one fact; the engine does not run Git
  or tree commands itself.
- Clarity updates are supplied by the caller after reading the user's answer. They are explicit and
  versioned state, but they are not an NLP classifier and the score is not a calibrated probability.
- Revisit is caller initiated and limited to one; the engine does not decide on its own which
  assumption is stale.
- Autoresearch records a contract only. T026/T043 must verify sources and create the research
  artifact.
- Planning is not implemented by this task; T024 consumes the spec. Only Windows 11 executed.
