import { z } from 'zod';

import { ROLE_CATALOG, type DroidRoleDefinition } from '../roles/catalog.js';
import { renderDroidMarkdown } from '../roles/droid.js';

import { HOOK_RUNTIME_SOURCE } from './hook-runtime.js';
import { WORKFLOW_PLUGIN_SURFACES } from './workflow-skills.js';

export const PLUGIN_NAME = 'droidkit' as const;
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
  /** The bundled `dk` CLI: one ES module that imports only Node built-ins. */
  runtimeSource: z.string().startsWith('#!/usr/bin/env node\n'),
  /** Licenses of the third-party code inlined into the runtime. */
  thirdPartyNotices: z.string().min(1),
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
name: dk-role-guide
description: Explain the generated DroidKit roles and their native tool policy. Use when the user asks which DroidKit roles exist, what a role may do, or why a droid is read-only.
user-invocable: true
allowed-tools:
  - Read
---

# DroidKit role guide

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
description: Show the DroidKit roles and generated native droids
---

Load the \`dk-role-guide\` skill and list the generated roles, their policy and their tier.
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
                args: ['${DROID_PLUGIN_ROOT}/hooks/dk-hook.mjs'],
                timeout: 5,
              },
            ],
          },
        ],
      ]),
    ),
  );

/** Machine-readable list of the roles and commands this build ships. */
export const pluginCatalog = (version: string) => ({
  name: PLUGIN_NAME,
  version,
  roles: ROLE_CATALOG.map((role) => ({
    droidName: role.droidName,
    omxRole: role.omxRole,
    role: role.role,
    displayName: role.displayName,
    policy: role.policy,
    tier: role.tier,
    tools: [...role.allowedTools],
  })),
  commands: ['dk-roles', ...WORKFLOW_PLUGIN_SURFACES.map((surface) => surface.commandName)],
});

/**
 * Pure generator for the distributable native plugin. The returned paths are relative to the
 * plugin root and are validated for traversal and case-insensitive collisions before return.
 */
export const generatePluginBundle = (input: PluginBundleInput): GeneratedPluginFile[] => {
  const parsed = pluginBundleInputSchema.parse(input);
  const roles = ROLE_CATALOG;
  const surfaceFiles: GeneratedPluginFile[] = [];
  for (const surface of WORKFLOW_PLUGIN_SURFACES) {
    surfaceFiles.push({
      path: `skills/${surface.skillDir}/SKILL.md`,
      content: surface.skillMarkdown,
    });
    surfaceFiles.push({
      path: `commands/${surface.commandName}.md`,
      content: surface.commandMarkdown,
    });
  }

  const readmeSurfaceLines = [
    `- \`droids/\`: ${String(roles.length)} native role droids`,
    `- \`skills/dk-role-guide/SKILL.md\`: generated role guide`,
    `- \`commands/dk-roles.md\`: \`/dk-roles\` command`,
    ...WORKFLOW_PLUGIN_SURFACES.map(
      (surface) => `- \`commands/${surface.commandName}.md\`: \`/${surface.commandName}\` command`,
    ),
    `- \`hooks/hooks.json\`: native lifecycle hook registration`,
    `- \`hooks/dk-hook.mjs\`: dependency-free bounded Stop/SubagentStop continuation bridge`,
    `- \`output-styles/dk-evidence.md\`: evidence-oriented output style`,
    `- \`output-styles/dk-concise.md\`: concise operator output style`,
    `- \`runtime/dk.mjs\`: the complete dk CLI in one file, used by the skills`,
  ].join('\n');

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
      content: `# DroidKit\n\n${PLUGIN_DESCRIPTION}.\n\nThis bundle is generated from the canonical role and workflow catalog. It ships the\ncompiled \`dk\` CLI at \`runtime/dk.mjs\`, so it needs Node.js 24 or newer but no separate install,\nTypeScript or build step.\n\n${readmeSurfaceLines}\n\nInstall through a marketplace; do not point a project at this directory as if it were a\nmarketplace itself.\n`,
    },
    {
      path: 'skills/dk-role-guide/SKILL.md',
      content: skillMarkdown(roles),
    },
    {
      path: 'commands/dk-roles.md',
      content: commandMarkdown(),
    },
    ...surfaceFiles,
    {
      path: 'hooks/hooks.json',
      content: hookConfig(),
    },
    {
      path: 'hooks/dk-hook.mjs',
      content: HOOK_RUNTIME_SOURCE,
    },
    {
      path: 'output-styles/dk-evidence.md',
      content: `---\nname: DroidKit Evidence\ndescription: Report verified evidence, unknowns and blockers explicitly\n---\n\nLead with the outcome. Separate observed evidence from inference, list failed or skipped checks,\nand never present a proposed workflow as implemented.\n`,
    },
    {
      path: 'output-styles/dk-concise.md',
      content: `---\nname: DroidKit Concise\ndescription: Compact status-first operator output without decorative prose\n---\n\nState the status, exit code, blocker (if any) and safe next action in short literal lines.\n`,
    },
    {
      path: 'runtime/dk.mjs',
      content: parsed.runtimeSource,
    },
    {
      path: 'runtime/THIRD_PARTY_NOTICES.md',
      content: parsed.thirdPartyNotices,
    },
    {
      path: 'runtime/catalog.json',
      content: json(pluginCatalog(parsed.version)),
    },
    ...roles.map((role) => ({
      path: `droids/${role.droidName}.md`,
      content: renderDroidMarkdown(role),
    })),
  ];
  return generatedPluginBundleSchema.parse(files);
};
