---
name: dk-code-review-workflow
description: Run independent read-only code and architecture review bound to an exact diff SHA.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Create
  - Execute
---

# DroidKit Code Review

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Get two independent opinions on a finished change.

1. The change must be committed and checked out. Find the base, for example `origin/main`.
2. Run `dk code-review run --base <ref> --objective "<what the change is for>"`. A code reviewer and
   an architecture reviewer read the exact diff in separate read-only Droid sessions (this spends
   credits).
3. Show the findings by severity with file and line. Check each one in the code before you agree
   with it, and say so when you think a reviewer is wrong.
4. Exit code 3 means changes are requested. Fix them only when the user asks. Never post the review
   anywhere without permission.

Arguments: $ARGUMENTS
