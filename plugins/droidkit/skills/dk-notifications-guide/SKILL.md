---
name: dk-notifications-guide
description: Configure optional, redacted DroidKit notifications for webhook, Discord, Telegram, Slack, OpenClaw, Clawdbot or custom argv commands.
user-invocable: true
allowed-tools:
  - Read
  - Execute
---

# DroidKit Notifications

Notifications are disabled by default. Only reference secrets via environment variable names
(`secretEnvRef`), never store raw webhooks or tokens in config files. Delivery always deduplicates
by `eventId`, enforces rate limits and redacts sensitive fields.

`node "${DROID_PLUGIN_ROOT}/runtime/dk.mjs" notifications` checks a channel without sending. Add `--send` only when the
user asks for a test message, because it is delivered for real.

Arguments: $ARGUMENTS
