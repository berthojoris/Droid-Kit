import { z } from 'zod';

import { DESIGN_COMMAND_MARKDOWN, designSkillMarkdown } from '../design/skill.js';
import { PERFORMANCE_COMMAND_MARKDOWN, performanceSkillMarkdown } from '../performance/skill.js';
import { ROLE_CATALOG, type DroidRoleDefinition } from '../roles/catalog.js';
import { renderDroidMarkdown } from '../roles/droid.js';

import { HOOK_RUNTIME_SOURCE } from './hook-runtime.js';

export const PLUGIN_NAME = 'oh-my-droid' as const;
export const PLUGIN_DESCRIPTION =
  'Independent workflow orchestration for Factory Droid CLI' as const;
export const PLUGIN_HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'UserPromptSubmit',
  'Notification',
  'Stop',
  'SubagentStop',
  'PreCompact',
  'SessionStart',
  'SessionEnd',
] as const;

const BUNDLE_PATH_PATTERN =
  /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export const generatedPluginFileSchema = z.strictObject({
  path: z.string().regex(BUNDLE_PATH_PATTERN, 'expected a safe relative bundle path'),
  content: z.string(),
});
export type GeneratedPluginFile = z.infer<typeof generatedPluginFileSchema>;

export const generatedPluginBundleSchema = z
  .array(generatedPluginFileSchema)
  .min(1)
  .superRefine((files, context) => {
    const paths = new Set<string>();
    for (const [index, file] of files.entries()) {
      const key = file.path.toLowerCase();
      if (paths.has(key)) {
        context.addIssue({
          code: 'custom',
          message: `bundle contains a case-insensitive path collision: ${file.path}`,
          path: [index, 'path'],
        });
      }
      paths.add(key);
    }
  });

export const pluginBundleInputSchema = z.strictObject({
  version: z.string().regex(SEMVER_PATTERN, 'expected a semver plugin version').default('0.0.0'),
});
export type PluginBundleInput = z.input<typeof pluginBundleInputSchema>;

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

const skillMarkdown = (roles: readonly DroidRoleDefinition[]): string => {
  const table = roles
    .map(
      (role) => `| \`${role.droidName}\` | ${role.displayName} | ${role.policy} | ${role.tier} |`,
    )
    .join('\n');
  return `---
name: omd-role-guide
description: Explain the generated Oh My Droid roles and their native tool policy. Use when the user asks which OMD roles exist, what a role may do, or why a droid is read-only.
user-invocable: true
allowed-tools:
  - Read
---

# Oh My Droid role guide

The plugin ships ${String(roles.length)} native droids. Their names are stable and all of them default
to the host model with \`inherit\`.

| Droid | Role | Policy | Tier |
| --- | --- | --- | --- |
${table}

Read-only droids never receive edit or execute tools. An internal droid is launched by the
leader for an assigned task, not exposed as an independent user workflow. Report the actual
catalog from this plugin; do not claim a role or workflow that is not listed here.
`;
};

const commandMarkdown = (): string => `---
description: Show the Oh My Droid roles and generated native droids
---

Load the \`omd-role-guide\` skill and list the generated roles, their policy and their tier.
User arguments: $ARGUMENTS
`;

const hookConfig = (): string =>
  json(
    Object.fromEntries(
      PLUGIN_HOOK_EVENTS.map((event) => [
        event,
        [
          {
            hooks: [
              {
                type: 'command',
                command: 'node',
                args: ['${DROID_PLUGIN_ROOT}/hooks/omd-hook.mjs'],
                timeout: 5,
              },
            ],
          },
        ],
      ]),
    ),
  );

const runtimeScript = (version: string): string => `#!/usr/bin/env node
import { readFile } from 'node:fs/promises';

const catalog = JSON.parse(
  await readFile(new URL('./catalog.json', import.meta.url), 'utf8'),
);
const args = process.argv.slice(2);
const command = args[0];

if (command === '--version' || command === 'version') {
  process.stdout.write('${version}\\n');
} else if (command === 'catalog' || command === '--catalog') {
  process.stdout.write(JSON.stringify(catalog, null, 2) + '\\n');
} else if (command === '--help' || command === 'help' || command === undefined) {
  process.stdout.write(
    'omd runtime ${version}\\n' +
      'Usage: node runtime/omd.mjs <version|catalog>\\n' +
      'This plugin runtime exposes generated metadata only; workflow commands are not yet implemented.\\n',
  );
} else {
  process.stderr.write('unknown omd runtime command: ' + command + '\\n');
  process.exitCode = 2;
}
`;

/**
 * Pure generator for the distributable native plugin. The returned paths are relative to the
 * plugin root and are validated for traversal and case-insensitive collisions before return.
 */
export const generatePluginBundle = (input: PluginBundleInput = {}): GeneratedPluginFile[] => {
  const parsed = pluginBundleInputSchema.parse(input);
  const roles = ROLE_CATALOG;
  const catalog = {
    name: PLUGIN_NAME,
    version: parsed.version,
    roles: roles.map((role) => ({
      droidName: role.droidName,
      omxRole: role.omxRole,
      role: role.role,
      displayName: role.displayName,
      policy: role.policy,
      tier: role.tier,
      tools: [...role.allowedTools],
    })),
  };
  const files: GeneratedPluginFile[] = [
    {
      path: '.factory-plugin/plugin.json',
      content: json({
        name: PLUGIN_NAME,
        description: PLUGIN_DESCRIPTION,
        version: parsed.version,
        author: { name: 'Project Maintainers' },
        license: 'MIT',
        keywords: ['droid', 'workflow', 'orchestration'],
      }),
    },
    {
      path: 'mcp.json',
      content: json({ mcpServers: {} }),
    },
    {
      path: 'README.md',
      content: `# Oh My Droid\n\n${PLUGIN_DESCRIPTION}.\n\nThis bundle is generated from the canonical role catalog. It ships compiled JavaScript for its\nsmall metadata runtime and does not need TypeScript or a build step on the user machine.\n\n- \`droids/\`: ${String(roles.length)} native role droids\n- \`skills/omd-role-guide/SKILL.md\`: generated role guide\n- \`skills/omd-design-contract/SKILL.md\`: generated design-contract workflow\n- \`skills/omd-performance-evaluator/SKILL.md\`: generated performance evaluator\n- \`commands/omd-roles.md\`: \`/omd-roles\` command\n- \`commands/omd-design.md\`: \`/omd-design\` command\n- \`commands/omd-performance-goal.md\`: \`/omd-performance-goal\` command\n- \`hooks/hooks.json\`: native lifecycle hook registration\n- \`hooks/omd-hook.mjs\`: dependency-free bounded Stop/SubagentStop continuation bridge\n- \`output-styles/omd-evidence.md\`: evidence-oriented output style\n- \`runtime/omd.mjs\`: dependency-free metadata runtime\n\nInstall through a marketplace; do not point a project at this directory as if it were a\nmarketplace itself.\n`,
    },
    {
      path: 'skills/omd-role-guide/SKILL.md',
      content: skillMarkdown(roles),
    },
    {
      path: 'skills/omd-design-contract/SKILL.md',
      content: designSkillMarkdown(),
    },
    {
      path: 'skills/omd-performance-evaluator/SKILL.md',
      content: performanceSkillMarkdown(),
    },
    {
      path: 'commands/omd-roles.md',
      content: commandMarkdown(),
    },
    {
      path: 'commands/omd-design.md',
      content: DESIGN_COMMAND_MARKDOWN,
    },
    {
      path: 'commands/omd-performance-goal.md',
      content: PERFORMANCE_COMMAND_MARKDOWN,
    },
    {
      path: 'hooks/hooks.json',
      content: hookConfig(),
    },
    {
      path: 'hooks/omd-hook.mjs',
      content: HOOK_RUNTIME_SOURCE,
    },
    {
      path: 'output-styles/omd-evidence.md',
      content: `---\nname: OMD Evidence\ndescription: Report verified evidence, unknowns and blockers explicitly\n---\n\nLead with the outcome. Separate observed evidence from inference, list failed or skipped checks,\nand never present a proposed workflow as implemented.\n`,
    },
    {
      path: 'runtime/omd.mjs',
      content: runtimeScript(parsed.version),
    },
    {
      path: 'runtime/catalog.json',
      content: json(catalog),
    },
    ...roles.map((role) => ({
      path: `droids/${role.droidName}.md`,
      content: renderDroidMarkdown(role),
    })),
  ];
  return generatedPluginBundleSchema.parse(files);
};
