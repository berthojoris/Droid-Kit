import { describe, expect, it } from 'vitest';

import {
  PLUGIN_HOOK_EVENTS,
  ROLE_CATALOG,
  WORKFLOW_PLUGIN_SURFACES,
  generatePluginBundle,
  generatedPluginBundleSchema,
  parseDroidMarkdown,
} from '../../src/index.js';

const files = generatePluginBundle({
  version: '1.2.3',
  runtimeSource: '#!/usr/bin/env node\n// runtime\n',
  thirdPartyNotices: '# notices\n',
});
const byPath = new Map(files.map((file) => [file.path, file.content]));

const jsonObject = (path: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(byPath.get(path) ?? '');
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`expected an object at ${path}`);
  }
  return value as Record<string, unknown>;
};

describe('generated plugin bundle', () => {
  it('contains every required native surface with deterministic paths', () => {
    const expectedCount = 12 + WORKFLOW_PLUGIN_SURFACES.length * 2 + ROLE_CATALOG.length;
    expect(files).toHaveLength(expectedCount);
    expect(byPath.size).toBe(files.length);
    expect([...byPath.keys()]).toEqual([
      '.factory-plugin/plugin.json',
      'mcp.json',
      'README.md',
      'skills/dk-role-guide/SKILL.md',
      'commands/dk-roles.md',
      ...WORKFLOW_PLUGIN_SURFACES.flatMap((surface) => [
        `skills/${surface.skillDir}/SKILL.md`,
        `commands/${surface.commandName}.md`,
      ]),
      'hooks/hooks.json',
      'hooks/dk-hook.mjs',
      'output-styles/dk-evidence.md',
      'output-styles/dk-concise.md',
      'runtime/dk.mjs',
      'runtime/THIRD_PARTY_NOTICES.md',
      'runtime/catalog.json',
      ...ROLE_CATALOG.map((role) => `droids/${role.droidName}.md`),
    ]);
    expect(files.some((file) => file.path.endsWith('.ts'))).toBe(false);
  });

  it('writes one valid droid per generated role and no duplicate names', () => {
    const names = new Set<string>();
    for (const role of ROLE_CATALOG) {
      const path = `droids/${role.droidName}.md`;
      const markdown = byPath.get(path);
      expect(markdown).toBeDefined();
      const parsed = parseDroidMarkdown(markdown ?? '');
      expect(parsed.frontmatter.name).toBe(role.droidName);
      expect(parsed.frontmatter.model).toBe('inherit');
      expect(parsed.frontmatter.tools).toEqual([...role.allowedTools]);
      expect(names.has(parsed.frontmatter.name)).toBe(false);
      names.add(parsed.frontmatter.name);
    }
    expect(names.size).toBe(18);
  });

  it('registers all documented hook events with the plugin-root variable', () => {
    const hooks = jsonObject('hooks/hooks.json');
    expect(Object.keys(hooks)).toEqual([...PLUGIN_HOOK_EVENTS]);
    for (const event of PLUGIN_HOOK_EVENTS) {
      const groups = hooks[event];
      expect(Array.isArray(groups)).toBe(true);
      const serialized = JSON.stringify(groups);
      expect(serialized).toContain('${DROID_PLUGIN_ROOT}/hooks/dk-hook.mjs');
      expect(serialized).not.toContain('--skip-permissions-unsafe');
    }
    expect(byPath.get('hooks/dk-hook.mjs')).toContain('process.stdin');
  });

  it('ships the supplied runtime and generated metadata', () => {
    expect(byPath.get('runtime/dk.mjs')).toBe('#!/usr/bin/env node\n// runtime\n');

    const catalog = jsonObject('runtime/catalog.json');
    const roles = catalog['roles'];
    expect(Array.isArray(roles)).toBe(true);
    expect(roles as unknown[]).toHaveLength(18);
    expect(catalog['version']).toBe('1.2.3');
  });

  it('keeps the role, droid, command and style surfaces discoverable', () => {
    const surfaces = new Set<string>();
    for (const file of files) {
      if (file.path.startsWith('skills/')) surfaces.add(`skills:${file.path.split('/')[1] ?? ''}`);
      if (file.path.startsWith('commands/')) {
        surfaces.add(`commands:${(file.path.split('/')[1] ?? '').replace(/\.md$/, '')}`);
      }
      if (file.path.startsWith('droids/')) {
        surfaces.add(`droids:${(file.path.split('/')[1] ?? '').replace(/\.md$/, '')}`);
      }
      if (file.path.startsWith('output-styles/')) {
        surfaces.add(`output-styles:${(file.path.split('/')[1] ?? '').replace(/\.md$/, '')}`);
      }
    }
    expect(surfaces.size).toBe(18 + 4 + WORKFLOW_PLUGIN_SURFACES.length * 2);
    expect(surfaces.has('skills:dk-design-contract')).toBe(true);
    expect(surfaces.has('commands:dk-design')).toBe(true);
    expect(surfaces.has('skills:dk-performance-evaluator')).toBe(true);
    expect(surfaces.has('commands:dk-performance-goal')).toBe(true);
    const skill = byPath.get('skills/dk-role-guide/SKILL.md') ?? '';
    expect(skill).toContain('dk-role-guide');
    expect(skill).toContain('dk-executor');
    expect(byPath.get('commands/dk-roles.md')).toContain('$ARGUMENTS');
  });

  it('ships the design contract skill and command without borrowed identity', () => {
    const skill = byPath.get('skills/dk-design-contract/SKILL.md') ?? '';
    const command = byPath.get('commands/dk-design.md') ?? '';
    expect(skill).toContain('name: dk-design-contract');
    expect(skill).toContain('user-invocable: true');
    expect(skill).toContain('WCAG 2.2 AA');
    expect(skill).toContain('DESIGN.md');
    expect(skill).toContain('Task: $ARGUMENTS');
    expect(skill).not.toMatch(/\b(?:Codex|OMX)\b/);
    expect(command).toContain('$ARGUMENTS');
    expect(command).toContain('dk-design-contract');
    expect(command).toContain('DESIGN.md');
  });

  it('ships the performance evaluator skill and command without borrowed identity', () => {
    const skill = byPath.get('skills/dk-performance-evaluator/SKILL.md') ?? '';
    const command = byPath.get('commands/dk-performance-goal.md') ?? '';
    expect(skill).toContain('name: dk-performance-evaluator');
    expect(skill).toContain('user-invocable: true');
    expect(skill).toContain('Execute');
    expect(skill).not.toContain('Bash');
    expect(skill).toContain('sample count (5-30)');
    expect(skill).toContain('SHA-256');
    expect(skill).toContain('Task: $ARGUMENTS');
    expect(skill).not.toMatch(/\b(?:Codex|OMX)\b/);
    expect(command).toContain('$ARGUMENTS');
    expect(command).toContain('dk-performance-evaluator');
    expect(command).toContain('noise');
  });

  it('rejects invalid versions and case-insensitive path collisions', () => {
    expect(() =>
      generatePluginBundle({
        version: 'not-semver',
        runtimeSource: '#!/usr/bin/env node\n',
        thirdPartyNotices: 'x',
      }),
    ).toThrow();
    expect(
      generatedPluginBundleSchema.safeParse([
        { path: 'droids/dk-executor.md', content: 'a' },
        { path: 'droids/DK-EXECUTOR.md', content: 'b' },
      ]).success,
    ).toBe(false);
    expect(
      generatedPluginBundleSchema.safeParse([{ path: 'droids/../escape.md', content: 'a' }])
        .success,
    ).toBe(false);
  });
});
