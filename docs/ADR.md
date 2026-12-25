# Architecture Decision Records
All are proposed unless verified by T001–T005. Update dated status and evidence before changing implementation.

| ADR | Decision | Alternatives / consequences |
|---|---|---|
| 001 | Native Droid plugin + optional TS runtime/CLI | Pure prompt skills faster but no durable guarantees; fork-and-replace Codex commands fails semantic/API differences. |
| 002 | SDK preferred through port; exec JSON/JSON-RPC fallback | SDK 0.12 docs show daemon/session support; unstable/changed APIs version-gated, no private protocol assumptions. |
| 003 | DroidKit owns durable goal/task state | Codex Goal API unavailable/not assumed in Droid; native Workstreams optional; no hidden host state mutation. |
| 004 | No required tmux/WSL | Native Windows primary, SDK sessions plus git worktrees; TUI optional. |
| 005 | Single-writer journal / snapshot | SQLite possible later if measured bottleneck; JSONL ease of audit, concurrency requires fencing; don't use flat shared task files as source of truth. |
| 006 | Prefix /dk-* commands | Unprefixed OMX names might collide with Droid built-ins; optional nonconflicting aliases only after discovery. |
| 007 | Model inherits default, explicit validated role/tier override | Hardcoding attractive model IDs may fail or silently spend more; explicit pin and fallback policy. |
| 008 | Plan/review/validation lifecycle evidence, not permission | Native host governs autonomy; no local authorization bypass. |
| 009 | Scoped isolated writer worktrees, read-only Task fast path | Shared checkout simpler but race/conflict risk; explicit base and integration. |
| 010 | Bounded autonomous workflows and cancellation | Infinite persistence risks surprise cost and corruption; limits configurable with user-approved increase. |
| 011 | Deprecated Missions not core, Workstreams opt-in | Avoid unstable/enterprise cloud dependency; adapter optional after local parity. |
| 012 | Release one canonical catalog and generated bundle | Avoid drift; verify plugin native manifest and compiled scripts from exact tarball. |
| 013 | No automatic network notifications/advisors | User controls privacy and costs; explicit opt-in and redacted content. |
| 014 | MIT compliance for reused materials; independent brand | Upstream MIT permits reuse with required notices, check third-party terms and name availability. |
| 015 | Visual references authorized, measured plus semantic checks | Pixel-only overfits and may violate permission; reproducible local baseline. |
| 016 | Native skills allowed-tools metadata is not security boundary | enforce tool policy using native restricted droids and engine permissions. |
| 017 | Data privacy by default, unknown cost metrics explicit | Local execution not necessarily offline; no billing claims from incomplete data. |
