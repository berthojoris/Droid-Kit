# T029 — Durable goal manager

Status: VERIFIED for the core goal manager. T029's typed CLI/MCP caller contract, scheduler integration and original OMX goal-loop wiring remain T034/T046.

## Scope

This task adds a project-local goal manager in `packages/core/src/goal/`:

- `types.ts` defines the strict Zod record, revision, checkpoint, steering and completion vocabulary. A goal binds the run id, the approved plan card and plan revision, the affected-path scope, the creating leader, the evidence source revision and a Task-compatible DAG.
- `engine.ts` validates creation, materializes tasks, enforces the legal task transitions and dependency order, applies append-only steering, and builds the strict completion record.
- `node-store.ts` writes `.omd/goals/<goalId>/` with exclusive creation, an immutable `revisions/NNNNNN/goal.json` snapshot per mutation, a hash-chained `ledger.jsonl` and an atomically replaced `goal.json` head. Loading verifies the directory, the ledger chain, every snapshot and the root identity. A missing or stale root that is byte-identical to a verified older snapshot is repaired; arbitrary root content is rejected, and atomic-write temp files are ignored.
- `errors.ts` and `paths.ts` expose stable error codes and artifact paths.

The manager consumes the accepted T028 plan card as execution authorization and the EvidenceRegistry as the strict final-evidence source. It does not call a host goal API, create a worktree, edit source, push or grant permission. The goal's evidence source is immutable for its lifetime; all evidence must be recorded against that captured source. An advancing run journal needs a future rebind (T034), not a silent acceptance of newer records.

## Evidence

The deterministic scenario is `docs/evidence/T029/flow.txt`. It creates a goal from `docs/evidence/T028/sample-card.json` (plan `p-88888888-8888-4888-8888-888888888888`, plan revision 0), completes one task, reloads at revision 3 with `g002-cli` ready, rejects a stale evidence checkpoint without writing a revision, completes the second task, appends an add and a supersede steering revision, then closes the goal through the strict gate. It also attempts a cyclic DAG and an unapproved card and records both as `invalid-input`.

Observed flow:

```
creationRevision=1
initialReady=g001-core
partialResumeRevision=3
partialResumeReady=g002-cli
steeringAddRevision=6
steeringSupersedeRevision=7
supersededTask=g003-note
completionRevision=8
goalStatus=completed
completedTasks=2
supersededTasks=1
staleEvidence=stale-evidence
invalidDag=invalid-input
invalidPlan=invalid-input
sourceSentinelSha256=7455fbf2620148ae76a9fed8c98f9b6d992bd210147d313ba7b989fe63d51592
sourceEdits=none
revisionCount=8
ledgerEntries=8
```

The completed projection is `sample-goal.json`; the append-only ledger is `sample-ledger.jsonl`.

| Artifact | SHA-256 |
| --- | --- |
| `flow.txt` | `34266fbcc53a49667a79e1ad4c1ae579a7082af934dd02982cc046c87e562355` |
| `sample-goal.json` | `c8aee5e3c83218b398af6abd6caed4d84fc3ca2b45fe51f173e5d9d6cc6d5fdf` |
| `sample-ledger.jsonl` | `039bd772442fd35c68e3bbfbfb10fd1f8328cbd25cae72d66d499b97527d8ae2` |

## Acceptance mapping

| TASK T029 acceptance | Evidence |
| --- | --- |
| DAG import with duplicate, missing, cyclic and out-of-scope rejection | `packages/core/test/goal/goal.test.ts`: creation/rejection cases; flow `invalidDag=invalid-input` |
| Checkpoint transitions, dependency order, attempts and resume | Unit cases “moves a task through running to completed and resumes from disk” and “rejects completion before dependencies and an exhausted attempt budget”; flow revision 3 |
| Fresh evidence binding, stale source/wrong task/failed/non-zero rejection | Unit case “rejects stale, failed, missing and wrong-task evidence without a new revision”; flow `staleEvidence=stale-evidence` |
| Append-only steering: add, split, reorder, revise, annotate, supersede/rewire | Four steering unit cases and the flow add/supersede revisions |
| Immutable revisions and tamper/rollback rejection | Unit case “rejects tampered revisions and a ledger whose head was rolled back”; flow reports 8 revisions and 8 ledger entries |
| Strict completion: all tasks, ordered final evidence, distinct independent approvals, invariants | Eight completion/storage gate unit cases; flow completes at revision 8 with `goal-code-reviewer` and `goal-architect` |
| No source edits while managing a goal | Flow `sourceEdits=none`; sentinel hash unchanged |

## Validation

Run on Windows 11 with Node v24.19.0 and pnpm 11.24.0:

| Command | Result |
| --- | --- |
| `pnpm exec vitest run packages/core/test/goal` | 20 tests passed |
| `pnpm format:check` | exit 0, all files formatted |
| `pnpm lint` | exit 0 |
| `pnpm typecheck` | exit 0 |
| `pnpm test` | 56 files, 616 tests passed |
| `pnpm build` | exit 0 |
| `pnpm check:plugin` | exit 0, 28 generated plugin files current |
| `pnpm verify:plugin` | exit 0, manifest valid |

## Boundaries and follow-ups

- No live model turn or Droid session was involved. This is a filesystem and schema proof, not a claim of SDK execution parity.
- The goal manager is not wired to the `omd ultragoal` CLI yet; caller identity, leader-only authorization and redacted JSON output belong to T046. The current API accepts its `createdBy`/review identities from the local caller and is not a security boundary.
- The goal ledger is separate from the run journal. The creation caller supplies the evidence source revision; it is validated against the registry but not resolved from the journal. Scheduling, worker leases and automatic run stitching remain T031/T034.
- Commit order is revision snapshot, ledger, then root projection. A missing or stale root that matches a verified revision is repaired on load, and stale atomic temp files are ignored. A crash between the revision snapshot and the ledger can still leave an unreferenced revision that fails closed; crash reconciliation and compaction remain T036.
- Strict mode is enforced for completion; the original OMX multi-goal loop, team bridge and cleanup orchestration remain T034.
- Only the Windows filesystem path was exercised. Linux and macOS remain CI/platform work, and realpath/junction defenses are covered by the existing platform primitives rather than a T029 cross-OS integration run.
- The known `packages/core/test/state/lock-fs.test.ts` concurrent stale-takeover flake did not reproduce in this run; it remains tracked separately and is unrelated to the goal manager.
