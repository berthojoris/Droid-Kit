---
name: dk-setup-workflow
description: Preview or apply scoped DroidKit setup with backups and managed AGENTS.md ownership.
user-invocable: true
allowed-tools:
  - Read
  - Execute
---

# DroidKit Setup

In the steps below, `dk` stands for this exact command:

```
node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs"
```

Run it from the project root. It prints JSON; the `next` field names the next step. Exit code 0
means done, 2 bad input, 3 blocked, 4 cancelled, 7 busy. When a command fails, read its message
and fix that problem. Never edit files under `.dk/` that a command created. For `--input`, write
the JSON to a file such as `.dk/input.json` first and pass the path.

Install the project files DroidKit manages.

1. Run `dk setup --json` for a preview, and show the user which files would change.
2. After they agree, run `dk setup --apply`. Existing files are backed up, text outside the managed
   section of AGENTS.md is kept, and a section the user edited stops the command.
3. `dk uninstall` previews the removal; `--apply` performs it.

Arguments: $ARGUMENTS
