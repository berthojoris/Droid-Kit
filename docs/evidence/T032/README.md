# T032 — Worker runtime (core contract complete, live lanes blocked)

Status: BLOCKED on the T003/T015 live SDK credential and the T004 native Task policy gate. The
core worker runtime, mailbox, both lane contracts, reporting and stale reaping are implemented and
verified with contract doubles. No live Droid SDK session, model turn or native Task is claimed.

Owner: leader.
Scope: `packages/core/src/workers/`, `packages/core/src/ports/native-task.ts`,
`packages/core/src/testing/fake-native-task.ts`, `packages/core/src/scheduler/engine.ts`
(`report`, `complete` on reported), `packages/core/src/policy/policy.ts` (write-tool helper),
`packages/core/test/workers/`, `packages/core/test/scheduler/`, `docs/evidence/T032/`.

## Implemented

- `types.ts` defines strict Zod boundaries for a worker plan, a read-only native Task request and
  handle, native Task events, worker handles/records/outcomes, and the six mailbox message types
  (`assign`, `ack`, `heartbeat`, `report`, `block`, `stop`). A native plan cannot carry a model,
  autonomy or effort setting or any write tool; a read-only role cannot declare write paths.
  `NativeTaskPort` and its request/handle/event schemas live in `ports/native-task.ts`. Native events
  carry the canonical `schemaVersion`/`eventId`/`at` envelope but remain a distinct lane vocabulary
  because a native Task has no Droid session reference; result summaries are sanitized and bounded
  before they reach the mailbox or record. The native allow-list admits only the fixed
  `NATIVE_READ_ONLY_TOOLS` baseline (`Read`, `Grep`, `Glob`, `LS`, `WebSearch`, `FetchUrl`), so a
  connector, tracker or agent-control tool cannot enter the read-only lane by name.
- `mailbox.ts` is a bounded, append-only run mailbox with a gap-free sequence, idempotent duplicate
  ids, participant direction checks, per-recipient acknowledgement, a retained-message limit and a
  validated snapshot/restore. It stores normalized protocol messages only, never prompts. Dispatch
  refuses to claim when the mailbox cannot hold an assign, acknowledgement, heartbeat and terminal
  message. Reads return deep copies, and restore rejects a message whose run id differs from the
  state run.
- `runtime.ts` owns the worker state machine. A claim is followed by an `assign`, a transport
  launch, an `ack` and then `Scheduler.start`; a launch failure releases the lease without consuming
  an attempt. The pump renews the lease on every event and on a bounded heartbeat timer, sends a
  coalesced mailbox heartbeat, and records a terminal report or block.
- A passing result is recorded through `Scheduler.report`, not `complete`. The task stays
  `reported` on a live lease; the leader must verify the claims and call `Scheduler.complete` with
  the same owner and token. A repeated report on a live lease merges evidence ids. `complete`
  accepts a `running` or `reported` task.
- Lane selection is native Task only for a task with no write paths and a read-only role; every
  writer uses the injected engine. The runtime validates the returned session/handle against the
  run, task and backend.
- Stale reaping reconciles scheduler leases and marks any worker whose task lease is gone or
  reassigned as `stale`, sends a `stop`, aborts its stream and interrupts the recorded handle. A
  timeout, a transport end before a result or an invalid event also stops the recorded handle before
  `wait` returns the failure, so a retry cannot race a still-running native Task. A foreign runtime
  cannot see, wait on or stop that worker. The runtime never enumerates processes, PIDs or global
  session state; process-level termination remains inside the engine adapter.
- Stop releases an unstarted lease without an attempt, cancels a running task, sanitizes the reason
  and is idempotent for an already-finalized worker. Close stops every owned active worker and
  refuses later dispatch.
- The scheduler addition is one canonical transition: `report` records evidence and `reported`
  status on the live lease; `complete` removes the lease and completes the task. A merged report
  above the 256-id cap is rejected as `invalid-input`, not misreported as lease loss. Terminal and
  phantom transitions still fail closed.

## Evidence

The deterministic fixture is `docs/evidence/T032/flow.txt`, produced by `node
docs/evidence/T032/flow.mjs` against the built `packages/core/dist` with a manual clock at
`2024-05-01T10:00:00.000Z` and `FakeEngine`/`FakeNativeTask`:

```text
lanes=w-1:native-task,w-2:engine
backends=native-task,sdk
claimTokens=w-1:2,w-2:4
startTokens=w-1:5,w-2:7
outcomes=reported,reported
reportedTasks=t-read:reported,t-write:reported
mailboxTypes=w-1:assign+ack+heartbeat+report,w-2:assign+ack+heartbeat+report
reports=w-1:pass/ev-read,w-2:pass/
completedTasks=t-read:completed,t-write:completed
completedEvidence=t-read:ev-read,t-write:-
mailboxSnapshot=8:8
mailboxPendingAfterAck=0
staleReaped=w-1
staleWorkerStatus=stale
staleTaskStatus=pending
staleEngineInterrupts=1
staleRetryToken=4->6
staleRetryStatus=completed
heartbeatToken=4->5
heartbeatKeptLease=true
foreignStop=unknown-worker
foreignInterrupts=0
ownedWorkerStatus=working
liveOutcome=reported
nativeStaleReaped=w-1
nativeStops=t-native-stale
nativeStaleEngineInterrupts=0
nativeStaleTaskStatus=pending
laneRejection=lane-rejected
laneRejectionTaskStatus=ready
laneRejectionMailbox=0
stopOutcome=stopped:cancelled
stopReason=operator stop
stopTaskStatus=cancelled
```

The fixture observes both lanes reaching `reported` with the mailbox sequence assign → ack →
heartbeat → report, leader completion after verification, a stale engine worker reaped with exactly
one interrupt and then retried, heartbeat renewal preventing a reap, a foreign runtime receiving
`unknown-worker` with zero foreign interrupts, a stale native worker stopped through the native
bridge with zero engine interrupts, lane rejection for a read-only role that declares writes, and
reason sanitization. It was generated twice with the same SHA-256.

| Artifact | SHA-256 |
| --- | --- |
| `flow.txt` | `c8ee427d6e0b20726e83f238f8da9275ee01bfa0035b465f1a6e803fe9414218` |

## Acceptance mapping

| TASK T032 acceptance | Evidence |
| --- | --- |
| SDK isolated lane | Flow `lanes`, `backends`, `startTokens`, `mailboxTypes`; worker test "completes one native read-only task and one isolated engine task"; the sdk double is the T015 mock contract, not a live SDK turn |
| Native Task read-only bridge | Flow `lanes` native lane and `nativeStops`; the `NativeTaskPort` + `FakeNativeTask` contract tests; host-side servicing and the real Task call remain T033/T004, so this is a bridge contract, not a live Task |
| Two lanes complete | Flow `outcomes=reported,reported` then `completedTasks=t-read:completed,t-write:completed` after the leader calls `complete` on the reported leases; both lanes are also exercised in the 17-case worker suite |
| ACK, mailbox, heartbeat/report | Flow `mailboxTypes=assign+ack+heartbeat+report`, `claimTokens`, `startTokens`, `mailboxSnapshot=8:8`, `mailboxPendingAfterAck=0`; mailbox unit cases for ordering, direction, duplicate ids, acks, limits and restore |
| Stale worker reaped | Flow `staleReaped`, `staleWorkerStatus=stale`, `staleTaskStatus=pending`, `staleEngineInterrupts=1`, `staleRetryToken=4->6`, `nativeStaleReaped`, `nativeStops`; worker tests for engine and native stale reaping |
| Own processes only | Flow `foreignStop=unknown-worker`, `foreignInterrupts=0`, `ownedWorkerStatus=working`; the runtime only interrupts a handle in its own worker map and checks the session backend before calling the engine. No PID enumeration or global kill exists. |

Targeted verification:

```text
$ pnpm exec vitest run packages/core/test/workers/workers.test.ts packages/core/test/scheduler/scheduler.test.ts
Test Files  2 passed (2)
Tests       45 passed (45)   (17 worker, 28 scheduler)

$ pnpm exec vitest run packages/core/test/workers/workers.test.ts
Test Files  1 passed (1)
Tests       17 passed (17)
```

Default suite:

```text
$ pnpm test
Test Files  59 passed | 1 skipped (60)
Tests       668 passed | 5 skipped (673)
```

Repository gates: `format:check`, `lint`, `typecheck`, `build` (28 generated plugin files, no drift),
`check:plugin` and `verify:plugin` all exit 0. The flow was run twice and both files hashed
identically.

## Independent review

Review found and we fixed: a timed-out or invalid-event worker abandoned its native handle; a report
whose merged evidence exceeded the schema cap was classified as lease loss; the native port lived in
the workers feature instead of `ports/`; native events lacked the canonical envelope; result summary
text reached the mailbox unsanitized; mailbox reads aliased stored report arrays and restore accepted
a message from another run; the fake native bridge reserved a task id forever, so the lane could not
retry; the five-name write denylist did not cover connector or tracker tools; heartbeat renewal was
implemented twice; `Mailbox.get`, `FakeNativeTask.launchedTaskIds`, the unused fake clock and a
redundant plan input alias were dead API; a low mailbox limit could start a worker that could not
record its terminal report; and literal `schemaVersion: 1` initialization ignored `SCHEMA_VERSION`.
The ARCHITECTURE sentence claiming the runtime proves worktree containment was narrowed: the runtime
routes writers to the engine and validates the handle, but binding `cwd` to the T030 worktree record
is T033.

Retained deliberately: `WorkerRecord` is a worker-lifecycle view; `AgentRecord` remains the T012
domain projection with a different field set. Mailbox messages are transport records, not the run
journal (T034). `lane`, `backend` and `handle.kind` stay explicit so a corrupt persisted record is
rejected instead of inferred. The worker lease mirror is a snapshot, while every scheduler mutation
still verifies the authoritative owner and token. `policy: 'read-only'` is an explicit native-bridge
contract.

## Boundaries and follow-ups

- Live SDK lane: T015 is BLOCKED because T003 has no `FACTORY_API_KEY`. The engine lane here is
  exercised against `FakeEngine` with backend `sdk`; it does not establish live SDK auth, streaming,
  cancellation or model behavior. The exec backend remains the proven live path.
- Live native Task lane: T004 found the Task tool blocked by policy in both modes. `NativeTaskPort`
  is OMD's own bridge contract; `FakeNativeTask` does not invoke Droid. A leader-side request/result
  adapter and the actual `Task`/`TaskOutput`/`TaskStop` calls are T033 work.
- The runtime is core-only. No production CLI, plugin hook or leader consumes it yet; T033 must
  wire dispatch, validation and completion, and T046/T051 must expose status.
- Mailbox state is in memory. Snapshot/restore exists, but durable storage, append-only journal,
  cross-process locking and crash recovery are T034/T036. Two runtimes sharing a scheduler are not
  coordinated; ownership is per-runtime and per-fencing token.
- A worker's pass result is a claim. The runtime records reported evidence ids but does not verify
  artifacts, scope, signatures or tests; T013/T033 must verify before `complete`. A reported task's
  lease remains live: the leader must validate and complete within the lease TTL, or heartbeat it
  while validating, otherwise the scheduler expires it as a timeout and retries.
- Heartbeat and timeout timers use the host clock. Tests and the flow use a manual clock plus
  explicit heartbeat/reap calls; the real interval firing path is not exercised deterministically.
  A transport that ignores its abort signal can delay a pump, but the terminal outcome settles
  through the race in `dispatch`.
- The native lane is a fast path for read-only roles with no declared write paths. It admits only
  the fixed `NATIVE_READ_ONLY_TOOLS` baseline and rejects connector, tracker and agent-control tools;
  this is fail-closed core validation, but native Droid policy remains authoritative. A read-only
  role with write paths is rejected outright. A stopped or finished native session can be relaunched
  for a retry; the fake now models that instead of reserving the task id forever.
- No prompt, transcript, token, secret or raw SDK error is stored. Failure reasons are sanitized and
  bounded; the mailbox stores protocol summaries only.
- Only Windows 11 was executed. Linux/macOS timer, process and path behavior remain CI/platform work
  (T059). No live model, child process or worktree was created by this task.
