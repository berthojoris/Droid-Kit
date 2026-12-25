---
name: dk-notifications-guide
description: Configure optional, redacted DroidKit notifications for webhook, Discord, Telegram, Slack, OpenClaw, Clawdbot or custom argv commands.
user-invocable: true
allowed-tools:
  - Read
---

# DroidKit Notifications

Notifications are disabled by default. Only reference secrets via environment variable names
(`secretEnvRef`), never store raw webhooks or tokens in config files. Delivery always deduplicates
by `eventId`, enforces rate limits and redacts sensitive fields.

Arguments: $ARGUMENTS
