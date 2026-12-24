# T030 — Git worktrees

Status: VERIFIED for the core worktree boundary. Scheduler integration, worker sessions and sequential integration remain T031/T032/T033.

## Scope

This task adds the owned worktree boundary in `packages/core/src/worktrees/` and the first local Git adapter in `packages/core/src/platform/git.ts`:

- `types.ts` defines the strict creation input, owned record and scope result. A record binds the repository root, common directory, controlled checkout, generated `omd/` branch, pinned base, head, task write paths, lifecycle status and timestamps.
- `manager.ts` discovers the repository, pins the current `HEAD` (an explicit base must equal it), and refuses to create when the base checkout is dirty. It walks the controlled root segment by segment with `lstat` and real-path containment, creates an exclusive `creating` record, creates the Git worktree, verifies the returned base/branch/path, then atomically records `ready`.
- `verifyScope` checks either current status or the committed range against the recorded write paths. A supplied result commit must equal the worktree `HEAD` (`stale-result`); committed and uncommitted files are unioned before the scope check. Paths are normalized and case-folded on Windows; a violation is reported without changing the worktree.
- `remove` checks status, refuses a dirty worktree unless `force` is explicitly true, removes only the owned checkout and records `removed`. It never stashes, resets, checks out the base, pushes or fetches. The branch ref is deliberately retained for inspection.
- `NodeGitPort` is argv-based with `shell:false`. It uses explicit `discover`, `createWorktree`, `removeWorktree`, `commit`, `diff` and `status` operations, refuses to remove the main working tree, and maps Git failures to stable port errors.

## Evidence

The deterministic real-Git fixture is `docs/evidence/T030/flow.txt`. It creates a temporary repository with fixed commit dates, then observes the following:

```
dirtyBase=dirty-base
dirtyBaseHeadUnchanged=true
dirtyBaseStashEntries=0
basePinned=true
initialStatusClean=true
initialScope=clean
scopeViolation=scope-violation
diffScope=src/app.ts
dirtyCleanup=dirty-worktree
forcedCleanup=removed
branchRetained=true
mainWorktreeRemove=invalid-input
branchConflict=git-conflict
junctionRoot=path-escape
observedWorktrees=1
```

The real fixture deliberately does not ignore `.omd/`; the manager filters its own state prefix from base-status checks, so a second controlled worktree can be created while the first record exists. The flow was regenerated twice with the same SHA-256. The only non-deterministic part is the generated temp directory, which is not written into the evidence.

| Artifact | SHA-256 |
| --- | --- |
| `flow.txt` | `afb725239e082862e31a2a04b33edd5d024b6a9a71efae6b12ccf06e8c4fa9e8` |

## Acceptance mapping

| TASK T030 acceptance | Evidence |
| --- | --- |
| Pinned base | Real test `creates, inspects, commits and removes a linked worktree`; flow `basePinned=true`; explicit mismatched base unit case |
| Generated safe names | Unit case checks the generated `omd/` branch and controlled path; branch/ref validation rejects traversal; flow `branch=omd/t030-evidence-evidence` |
| Dirty repo preservation | Real test `fails closed on a dirty base and never stashes local work`; flow `dirtyBase=dirty-base`, `dirtyBaseHeadUnchanged=true`, `dirtyBaseStashEntries=0` |
| Scope diff checks | Unit status, committed in-scope diff, out-of-scope committed diff and stale result cases; real test checks status, commit and diff; flow `scopeViolation=scope-violation`, `diffScope=src/app.ts` |
| Conflict fixture | Real test `reports a Git branch conflict and leaves one main worktree`; flow `branchConflict=git-conflict`, `observedWorktrees=1` |
| Dirty base and junction fixtures | Real tests; fake junction case; flow `junctionRoot=path-escape` |
| No unauthorized stash | No stash command exists in the adapter or manager; real test reads the stash list and observes zero entries before and after failed dirty operations |

Targeted verification (real Git tests are opt-in because they create and remove local worktrees):

```text
$env:OMD_TEST_GIT='1'; pnpm exec vitest run packages/core/test/worktrees packages/core/test/ports/ports.test.ts
Test Files  3 passed (3)
Tests       21 passed (21)
```

The default suite runs the fake-manager cases and reports the five real-Git cases as skipped:

```text
pnpm test
Test Files  57 passed | 1 skipped (58)
Tests       623 passed | 5 skipped (628)
```

Repository gates: `format:check`, `lint`, `typecheck`, `build` (28 generated plugin files), `check:plugin` and `verify:plugin` all exit 0.

## Boundaries and follow-ups

- No live model or Droid session is involved. The real tests execute local Git only; they do not establish worker runtime or SDK behavior.
- The manager is a core API, not a CLI or scheduler. Lease ownership, task assignment, worker launch and evidence upload remain T031/T032.
- A crash after Git creates a checkout but before the `ready` record is written leaves a `creating` or `failed` record and an inspectable checkout. Automatic reconciliation of that window belongs to T036; the manager fails closed rather than guessing ownership.
- A dirty base is rejected rather than snapshotted. There is no explicit snapshot action yet; callers must preserve or commit their own work.
- Scope checks cover Git-visible changes only. Ignored files are outside the diff and are not treated as task deliverables; integration must still verify the exact patch and evidence.
- Diff digests hash the raw `git diff --binary` patch written by Git to a private temp file; the digest is over bytes, not decoded UTF-8 text, so non-UTF-8 and binary content are not lossy.
- The scope proof covers mode changes and file names, not file content. A task that writes in-scope files but unacceptable content still needs review of the exact patch.
- Non-forced cleanup refuses a dirty worktree. Forced cleanup is explicit and removes the checkout but retains the branch ref; no branch deletion is implemented.
- The controlled path walk has the normal local filesystem TOCTOU limits between `lstat` and a later command; it rejects symlink/junction redirection at both ends and does not follow a resolved escape. Stronger directory-handle isolation is future hardening.
- Only Windows was executed. Linux and macOS adapter behavior remains CI/platform work (T059), and the real test skips when Git is unavailable rather than pretending success.
