# T008 — Durable event journal and snapshots

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).

## Scope

`packages/core/src/state/` implements the append-only source of truth and its materialized cache:

- `journal.ts` — `EventJournal.open`, `append(draft, expectedRevision)`, `readAll`, `replay`.
  One canonical JSON event per line; revisions start at 1 and are contiguous; every later line
  carries `prevHash = SHA-256(canonicalJson(previous event without prevHash))`. Duplicate event
  ids, journal-owned fields, malformed payloads and a foreign `runId` are rejected before any
  write. In-process appends are serialized through one promise queue.
- `snapshot.ts` — `SnapshotStore.writeSnapshot(projection)` and `readSnapshot({ runId?, revision?,
  lastEventHash? })`. Temp file in the same directory, file fsync, atomic rename, then directory
  fsync (`'synced' | 'unsupported'`). Reads reject missing, malformed, stale-revision, stale-hash
  and foreign-run snapshots, plus a snapshot whose `run.id` disagrees with `runId`.
- `projection.ts` — deterministic replay of the 14 event types into run, tasks, evidence ids and
  agent ids; a merge that would violate `taskSchema` keeps the last valid task document.
- `canonical.ts` — code-unit key sorting, non-finite number rejection, SHA-256 of the event body.
- `fs-port.ts` / `node-fs.ts` — injectable filesystem contract and the Node implementation.
- `atomic.ts` — internal atomic replace helper used for snapshot and quarantine repair.
- `errors.ts` — typed `JournalError` codes with positions, never payload or file contents.

## Quarantine behavior

Only a final line that is truncated/invalid JSON or schema-invalid is quarantined. The tail is
copied to `events.corrupt-<ISO stamp>.txt` with fsync, never overwriting an existing file
(`-2`, `-3` suffixes), then the journal is atomically replaced with the valid prefix. An invalid
middle line, duplicate id, revision/hash break or mixed `runId` throws `CorruptJournalError` and
leaves the file byte-identical. A valid final line without a newline is accepted and normalized
on the next append; extra blank lines and CRLF are tolerated.

## Validation

```text
pnpm format:check          exit 0
pnpm lint                  exit 0
pnpm typecheck             exit 0
pnpm test                  exit 0 — 24 files / 316 tests
pnpm build                 exit 0
pnpm exec vitest run packages/core/test/state
                           exit 0 — 5 files / 52 tests
```

The state suite covers crash before/after append, partial tail, duplicate id, mixed run id,
corrupt middle line, quarantine name collision, stale snapshot, malformed snapshot, fsync
ordering, stale-handle size witness, concurrent in-process appends and replay equality.

## Decisions and limitations

- A failed append sets an `indeterminate` flag; later appends on that handle fail with `io` until
  the journal is reopened. Reopening quarantines a torn tail.
- A handle compares the on-disk byte size before appending; this detects a stale handle, not a
  same-size external rewrite. Cross-process exclusion and fencing belong to T009.
- Directory fsync is unsupported on this Windows host and recorded as such; the atomic rename
  still commits the file.
- Snapshot is a cache, never an authority: every read is compared to the caller's expected run,
  revision and hash.
- A journal with more than one `runId` is rejected. The original worker left this to T029; the
  leader closed it here because a run-scoped journal must not mix identities.
