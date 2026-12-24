---
name: omd-role-guide
description: Explain the generated Oh My Droid roles and their native tool policy. Use when the user asks which OMD roles exist, what a role may do, or why a droid is read-only.
user-invocable: true
allowed-tools:
  - Read
---

# Oh My Droid role guide

The plugin ships 18 native droids. Their names are stable and all of them default
to the host model with `inherit`.

| Droid | Role | Policy | Tier |
| --- | --- | --- | --- |
| `omd-explore` | Explore | read-only | light |
| `omd-analyst` | Analyst | read-only | heavy |
| `omd-planner` | Planner | read-only | heavy |
| `omd-architect` | Architect | read-only | heavy |
| `omd-debugger` | Debugger | scoped-write | medium |
| `omd-executor` | Executor | scoped-write | medium |
| `omd-team-executor` | Team Executor | scoped-write | medium |
| `omd-verifier` | Verifier | read-only | heavy |
| `omd-code-reviewer` | Code Reviewer | read-only | heavy |
| `omd-dependency-expert` | Dependency Expert | scoped-write | medium |
| `omd-test-engineer` | Test Engineer | scoped-write | medium |
| `omd-designer` | Designer | scoped-write | medium |
| `omd-writer` | Writer | scoped-write | medium |
| `omd-git-master` | Git Master | scoped-write | medium |
| `omd-code-simplifier` | Code Simplifier | scoped-write | medium |
| `omd-researcher` | Researcher | read-only | heavy |
| `omd-critic` | Critic | read-only | heavy |
| `omd-vision` | Vision | read-only | heavy |

Read-only droids never receive edit or execute tools. An internal droid is launched by the
leader for an assigned task, not exposed as an independent user workflow. Report the actual
catalog from this plugin; do not claim a role or workflow that is not listed here.
