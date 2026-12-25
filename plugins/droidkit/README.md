# DroidKit

Independent workflow orchestration for Factory Droid CLI.

This bundle is generated from the canonical role and workflow catalog. It ships the
compiled `dk` CLI at `runtime/dk.mjs`, so it needs Node.js 24 or newer but no separate install,
TypeScript or build step.

- `droids/`: 18 native role droids
- `skills/dk-role-guide/SKILL.md`: generated role guide
- `commands/dk-roles.md`: `/dk-roles` command
- `commands/dk-design.md`: `/dk-design` command
- `commands/dk-performance-goal.md`: `/dk-performance-goal` command
- `commands/dk-visual-ralph.md`: `/dk-visual-ralph` command
- `commands/dk-autoresearch.md`: `/dk-autoresearch` command
- `commands/dk-git-master.md`: `/dk-git-master` command
- `commands/dk-ask.md`: `/dk-ask` command
- `commands/dk-hud.md`: `/dk-hud` command
- `commands/dk-wiki.md`: `/dk-wiki` command
- `commands/dk-skill.md`: `/dk-skill` command
- `commands/dk-configure-notifications.md`: `/dk-configure-notifications` command
- `commands/dk-migrate.md`: `/dk-migrate` command
- `commands/dk-deep-interview.md`: `/dk-deep-interview` command
- `commands/dk-plan.md`: `/dk-plan` command
- `commands/dk-ralplan.md`: `/dk-ralplan` command
- `commands/dk-best-practice-research.md`: `/dk-best-practice-research` command
- `commands/dk-analyze.md`: `/dk-analyze` command
- `commands/dk-ultragoal.md`: `/dk-ultragoal` command
- `commands/dk-autopilot.md`: `/dk-autopilot` command
- `commands/dk-team.md`: `/dk-team` command
- `commands/dk-ultraqa.md`: `/dk-ultraqa` command
- `commands/dk-code-review.md`: `/dk-code-review` command
- `commands/dk-ai-slop-cleaner.md`: `/dk-ai-slop-cleaner` command
- `commands/dk-cancel.md`: `/dk-cancel` command
- `commands/dk-doctor.md`: `/dk-doctor` command
- `commands/dk-setup.md`: `/dk-setup` command
- `hooks/hooks.json`: native lifecycle hook registration
- `hooks/dk-hook.mjs`: dependency-free bounded Stop/SubagentStop continuation bridge
- `output-styles/dk-evidence.md`: evidence-oriented output style
- `output-styles/dk-concise.md`: concise operator output style
- `runtime/dk.mjs`: the complete dk CLI in one file, used by the skills

Install through a marketplace; do not point a project at this directory as if it were a
marketplace itself.
