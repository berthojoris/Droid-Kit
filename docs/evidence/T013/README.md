# T013 — Evidence registry verification

Status: VERIFIED on Windows 11 (Node v24.19.0, pnpm 11.24.0).
Owner: leader
Scope: `packages/core/src/evidence/`, `packages/core/test/evidence/`

## What was implemented

- `EvidenceRegistry.recordEvidence` parses the evidence payload and journal source at the
  boundary, resolves every declared artifact through `realPathInside`, rejects missing,
  duplicate, digest-mismatched, size-mismatched and root-escaping artifacts, and writes one
  immutable record with exclusive-create semantics.
- Records carry a SHA-256 digest over a canonical, explicitly rebuilt body. Reading a record
  revalidates the digest, so an edited record is rejected as `record-tampered` instead of being
  trusted.
- `readRecord(evidenceId, expectedSource)` and `assertFresh` reject evidence bound to a different
  journal revision or last-event hash (`stale-source`).
- `recordReview` writes one immutable receipt per evidence item and role. The receipt binds the
  evidence id, record digest, source revision and source hash; the reviewer must differ from both
  the recorded validator and the author by identity and, when present, session id.
- `assertReceiptBinding` rechecks the record digest, current journal source, receipt binding and
  reviewer independence. Approval of a non-passing record is rejected.
- Evidence ids are schema-validated before they become file names, preventing path traversal
  through the public read helpers.
- `NodeEvidenceFs.writeExclusive` uses `wx`, writes and fsyncs before returning, preserves an
  existing record on `EEXIST`, and removes only a partially written file created by the same call.

## Acceptance evidence

| TASK.md acceptance condition | Verification |
| --- | --- |
| Missing artifact rejected | `rejects a missing artifact and writes nothing`; no record file written |
| Artifact digest/size checked | `rejects a digest mismatch and a size mismatch` |
| Artifact containment | `rejects a declared artifact outside the artifact root`; `rejects a symlink escape when links are available` |
| Stale source rejected | `rejects a record bound to a different journal source`; `rejects a receipt after the source or record changed` |
| Immutable record | `does not overwrite an existing record`; `validates artifacts, writes an immutable record and reads it back` |
| Tamper detection | `rejects missing, malformed and tampered records` (in-memory and on-disk edits) |
| No self-approval | `rejects self-approval by identity and by session`; validator identity/session included |
| Passing evidence required for approval | `cannot approve a non-passing record but may reject it` |

Targeted verification:

```text
pnpm exec vitest run packages/core/test/evidence
Test Files  1 passed (1)
Tests       16 passed (16)
```

Repository gates:

```text
pnpm format:check   exit 0
pnpm lint           exit 0
pnpm typecheck      exit 0
pnpm test           exit 0  (28 files, 375 tests)
pnpm build          exit 0
```

## Limitations

- Review evidence is a lifecycle artifact, not a host permission. It cannot grant or widen Droid
  permissions.
- The registry stores absolute validated artifact paths; artifact files are not copied, so a
  later artifact mutation is detected through the recorded digest only when a consumer rehashes
  the file.
- Receipt files are keyed by `evidenceId` and role; a second verdict for the same role requires a
  new evidence item. This is intentional immutability, not a review workflow.
- Windows was the executed host. POSIX and macOS execution remain covered by the T059 matrix.
