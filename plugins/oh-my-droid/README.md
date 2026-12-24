# Oh My Droid

Independent workflow orchestration for Factory Droid CLI.

This bundle is generated from the canonical role catalog. It ships compiled JavaScript for its
small metadata runtime and does not need TypeScript or a build step on the user machine.

- `droids/`: 18 native role droids
- `skills/omd-role-guide/SKILL.md`: generated role guide
- `skills/omd-design-contract/SKILL.md`: generated design-contract workflow
- `skills/omd-performance-evaluator/SKILL.md`: generated performance evaluator
- `commands/omd-roles.md`: `/omd-roles` command
- `commands/omd-design.md`: `/omd-design` command
- `commands/omd-performance-goal.md`: `/omd-performance-goal` command
- `hooks/hooks.json`: native lifecycle hook registration
- `hooks/omd-hook.mjs`: dependency-free bounded Stop/SubagentStop continuation bridge
- `output-styles/omd-evidence.md`: evidence-oriented output style
- `runtime/omd.mjs`: dependency-free metadata runtime

Install through a marketplace; do not point a project at this directory as if it were a
marketplace itself.
