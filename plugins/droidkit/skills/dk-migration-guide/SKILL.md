---
name: dk-migration-guide
description: Show migration replacements for deprecated, merged and retired OMX 0.28.5 skills, roles and commands.
user-invocable: true
allowed-tools:
  - Read
---

# DroidKit Migration Guide

Legacy aliases never auto-execute edits. Use the replacement surface listed below.

| Legacy | Kind | Status | Replacement | Guidance |
| --- | --- | --- | --- | --- |
| `ralph` | skill | deprecated | `/dk-ultragoal` | Use /dk-ultragoal for durable evidence-bound goal loops. |
| `ultrawork` | skill | deprecated | `/dk-team` | Use /dk-team for bounded parallel execution with isolated worktrees. |
| `pipeline` | skill | deprecated | `/dk-autopilot` | Use /dk-autopilot for staged interview -> plan -> execute -> QA orchestration. |
| `autoresearch-goal` | skill | deprecated | `/dk-autoresearch` | Use /dk-autoresearch with an explicit script or independent architect validator. |
| `configure-discord` | skill | merged | `/dk-configure-notifications` | Use /dk-configure-notifications with channel=discord and secretEnvRef. |
| `configure-telegram` | skill | merged | `/dk-configure-notifications` | Use /dk-configure-notifications with channel=telegram and secretEnvRef. |
| `configure-slack` | skill | merged | `/dk-configure-notifications` | Use /dk-configure-notifications with channel=slack and secretEnvRef. |
| `configure-openclaw` | skill | merged | `/dk-configure-notifications` | Use /dk-configure-notifications with channel=openclaw and explicit opt-in. |
| `omx-explore` | command | retired | `dk-explore` | The standalone explore CLI command is retired; use the native dk-explore read-only droid. |
| `visual-verdict` | skill | retired | `/dk-visual-ralph` | Use /dk-visual-ralph with an approved reference and semantic/accessibility checks. |
| `web-clone` | skill | retired | `/dk-visual-ralph` | Automatic cloning is retired; supply an authorized reference to /dk-visual-ralph. |
| `ralph-init` | skill | deprecated | `/dk-ultragoal` | Initialize goals through /dk-ultragoal and an approved plan card. |
| `prometheus-strict` | skill | deprecated | `/dk-ralplan` | Use /dk-plan or /dk-ralplan for strict reviewed planning. |
| `missions` | command | deprecated | `dk mission` | Factory Missions are deprecated; DroidKit ships its local locked omd mission batch runner. |
| `tdd` | skill | merged | `/dk-ultraqa` | Use /dk-ultraqa with --tests for bounded validator-backed verification cycles. |
| `build-fix` | skill | merged | `/dk-ultraqa` | Use /dk-ultraqa with --build for bounded build-repair loops. |
| `security-review` | skill | merged | `/dk-code-review` | Use /dk-code-review for independent code and architecture review lanes. |

Arguments: $ARGUMENTS
