# T004 hook lifecycle evidence

Captured on 2026-12-24 from the installed `omd-hello` plugin against Droid CLI 1.41.0 on Windows 11.
The capture hook is a Node script invoked in exec form:

```json
{
  "type": "command",
  "command": "node",
  "args": ["${DROID_PLUGIN_ROOT}/hooks/capture.mjs"],
  "timeout": 10
}
```

The hook writes sanitized records to `.omd/hook-events.jsonl` under `DROID_PROJECT_DIR`. It records
the event name, session ID, cwd (replaced with `<sandbox>` in the checked-in evidence), permission
mode, tool name, whether a prompt was present, prompt length, `stop_hook_active`,
`tool_execution_count`, `calling_session_id`, `source`, `trigger`, `reason`, and whether a
notification message was present. It never records prompt text, transcript paths, tool payload
contents, or notification text.

The probe installed the plugin at project scope in a throwaway Git repository, registered the local
marketplace, ran one-shot and interactive sessions, then uninstalled the plugin and removed the
marketplace. The post-test plugin list and marketplace list match the recorded baseline.

## Events observed

| Event | Observed | Key fields |
|---|---|---|
| `SessionStart` | yes, startup, resume, and compact | `source: startup`, `resume`, `compact`; `permission_mode: auto-low` |
| `UserPromptSubmit` | yes, multiple sessions | `hasPrompt: true`, `promptLength` present |
| `PreToolUse` | yes, earlier probe | `tool_name: Read` |
| `PostToolUse` | yes, earlier probe | `tool_name: Read` |
| `Stop` | yes, completed turns | `stop_hook_active: false`, `tool_execution_count: 0` |
| `SubagentStop` | blocked | native `Task` tool is `status: blocked` at low and medium autonomy |
| `PreCompact` | yes, manual | `trigger: manual`, followed by `SessionStart` with `source: compact` |
| `SessionEnd` | yes | `reason: other` for exec and one interactive exit; `reason: prompt_input_exit` for Ctrl+C exit |
| `Notification` | not triggered | no notification event occurred during the probes |
| User cancellation | yes | Esc during generation produced no `Stop` and no relaunch |

Raw sanitized records: `hook-events.jsonl`. Event-specific notes: `session-end.txt`,
`precompact.txt`, `cancel.txt`, `task-tool-status.txt`.

## Findings

- `${DROID_PLUGIN_ROOT}` expanded correctly in exec form on Windows.
- Plugin hooks ran with `permission_mode: auto-low` for `droid exec --auto low`.
- A manual `/compact` in the interactive TUI emitted `PreCompact` before compaction and then
  `SessionStart` with `source: compact`. The `PostCompact` event does not exist.
- `SessionEnd` fires for one-shot exec and interactive exits. The `reason` values observed were
  `other` and `prompt_input_exit`; consumers must not assume a fixed vocabulary beyond these
  observations.
- User cancellation bypassed `Stop`. The cancelled session had `SessionStart`,
  `UserPromptSubmit`, and later `SessionEnd`, but no `Stop` and no second prompt submission. The
  probe had no active OMD workflow, so this proves native hook behavior only; workflow relaunch
  prevention still needs the T019/T036 integration tests.
- `SubagentStop` could not be captured because the native `Task` tool is blocked by the current
  policy at both low and medium autonomy. No payload shape is claimed from a real run.
- No prompt content or notification text was captured, matching the privacy boundary in
  `docs/SECURITY.md`.

## Remaining probes

- Automatic compaction `PreCompact` (`trigger` value not yet observed).
- Real `SubagentStop` payload when the host policy allows `Task`.
- `Notification` payload and opt-in behavior.
- Linux and macOS plugin-root and hook execution.
