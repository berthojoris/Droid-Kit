---
name: dk-role-guide
description: Explain the generated DroidKit roles and their native tool policy. Use when the user asks which DroidKit roles exist, what a role may do, or why a droid is read-only.
user-invocable: true
allowed-tools:
  - Read
---

# DroidKit role guide

The plugin ships 18 native droids. Their names are stable and all of them default
to the host model with `inherit`.

| Droid | Role | Policy | Tier |
| --- | --- | --- | --- |
| `dk-explore` | Explore | read-only | light |
| `dk-analyst` | Analyst | read-only | heavy |
| `dk-planner` | Planner | read-only | heavy |
| `dk-architect` | Architect | read-only | heavy |
| `dk-debugger` | Debugger | scoped-write | medium |
| `dk-executor` | Executor | scoped-write | medium |
| `dk-team-executor` | Team Executor | scoped-write | medium |
| `dk-verifier` | Verifier | read-only | heavy |
| `dk-code-reviewer` | Code Reviewer | read-only | heavy |
| `dk-dependency-expert` | Dependency Expert | scoped-write | medium |
| `dk-test-engineer` | Test Engineer | scoped-write | medium |
| `dk-designer` | Designer | scoped-write | medium |
| `dk-writer` | Writer | scoped-write | medium |
| `dk-git-master` | Git Master | scoped-write | medium |
| `dk-code-simplifier` | Code Simplifier | scoped-write | medium |
| `dk-researcher` | Researcher | read-only | heavy |
| `dk-critic` | Critic | read-only | heavy |
| `dk-vision` | Vision | read-only | heavy |

Read-only droids never receive edit or execute tools. An internal droid is launched by the
leader for an assigned task, not exposed as an independent user workflow. Report the actual
catalog from this plugin; do not claim a role or workflow that is not listed here.
