# T004 hook lifecycle evidence

Captured on 2026-12-24 from the installed `omd-hello` plugin. The capture hook is a Node script invoked in exec form:

```json
{
  "type": "command",
  "command": "node",
  "args": ["${DROID_PLUGIN_ROOT}/hooks/capture.mjs"],
  "timeout": 10
}
```

The hook writes sanitized records to `.omd/hook-events.jsonl` under `DROID_PROJECT_DIR`. It records the event name, session ID, cwd, permission mode, tool name, whether a prompt was present, prompt length, `stop_hook_active`, `tool_execution_count`, `calling_session_id`, `source`, and `trigger`. It never records prompt text, transcript paths, or tool payload contents.

## Events observed

| Event | Observed | Key fields |
|---|---|---|
| `SessionStart` | yes, twice | `source: startup`, `permission_mode: auto-low` |
| `UserPromptSubmit` | yes, twice | `hasPrompt: true`, `promptLength` present |
| `PreToolUse` | yes | `tool_name: Read` |
| `PostToolUse` | yes | `tool_name: Read` |
| `Stop` | yes, twice | `stop_hook_active: false`, `tool_execution_count: 0/1` |
| `SubagentStop` | not yet captured | requires a Task subagent run |
| `PreCompact` | not yet captured | requires manual or automatic compaction |
| `SessionEnd` | not yet captured | one-shot `droid exec` may end without it |

Raw sanitized records: `hook-events.jsonl`.

## Findings

- The plugin-root variable `${DROID_PLUGIN_ROOT}` expanded correctly in exec form on Windows.
- Plugin hooks ran with `permission_mode: auto-low` for `droid exec --auto low`.
- `Stop` ran after the turn and did not block. The record shows `stop_hook_active: false`, which is the value to check before requesting another continuation.
- The documented absence of `PostCompact` and `SubagentStart` is consistent with the official event list; neither was registered.
- No prompt content was captured, matching the privacy boundary in `docs/SECURITY.md`.

## Remaining probes

- `SubagentStop` with a Task subagent, including `calling_session_id`.
- `PreCompact` manual and automatic triggers.
- `SessionEnd` behavior for one-shot runs.
- User cancellation: confirm a stopped turn does not relaunch the workflow.
