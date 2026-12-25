import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { PLUGIN_HOOK_EVENTS, parseDroidMarkdown, type DroidFrontmatter } from '@droidkit/core';

const pluginRoot = path.resolve('plugins/droidkit');

const walk = async (directory: string, prefix = ''): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const relative = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...(await walk(path.join(directory, entry.name), relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
};

const readJson = async (relative: string): Promise<Record<string, unknown>> => {
  const raw = await readFile(path.join(pluginRoot, relative), 'utf8');
  const value: unknown = JSON.parse(raw);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`expected an object at ${relative}`);
  }
  return value as Record<string, unknown>;
};

describe('packaged DroidKit plugin', () => {
  it('contains a complete native layout with no TypeScript runtime', async () => {
    const files = await walk(pluginRoot);
    expect(files).toContain('.factory-plugin/plugin.json');
    expect(files).toContain('skills/dk-role-guide/SKILL.md');
    expect(files).toContain('skills/dk-design-contract/SKILL.md');
    expect(files).toContain('skills/dk-performance-evaluator/SKILL.md');
    expect(files).toContain('commands/dk-roles.md');
    expect(files).toContain('commands/dk-design.md');
    expect(files).toContain('commands/dk-performance-goal.md');
    expect(files).toContain('hooks/hooks.json');
    expect(files).toContain('hooks/dk-hook.mjs');
    expect(files).toContain('output-styles/dk-evidence.md');
    expect(files).toContain('runtime/dk.mjs');
    expect(files.some((file) => /\.(ts|tsx|mts|cts)$/.test(file))).toBe(false);
  });

  it('has a valid manifest and no case-insensitive surface collisions', async () => {
    const manifest = await readJson('.factory-plugin/plugin.json');
    expect(manifest['name']).toBe('droidkit');
    expect(manifest['version']).toMatch(/^\d+\.\d+\.\d+/);
    expect(manifest['license']).toBe('MIT');

    const files = await walk(pluginRoot);
    const names = new Map<string, string>();
    for (const file of files) {
      const [surface, second] = file.split('/');
      if (
        surface !== 'skills' &&
        surface !== 'commands' &&
        surface !== 'droids' &&
        surface !== 'output-styles'
      ) {
        continue;
      }
      const name = `${surface}:${(second ?? '').replace(/\.md$/, '')}`;
      expect(names.has(name.toLowerCase())).toBe(false);
      names.set(name.toLowerCase(), file);
    }
    expect(names.size).toBeGreaterThanOrEqual(25);
    expect(files).toContain('commands/dk-grill-me.md');
    expect(files).not.toContain('commands/dk-deep-interview.md');
    expect(files).not.toContain('skills/dk-deep-interview-workflow/SKILL.md');
    const skill = await readFile(
      path.join(pluginRoot, 'skills/dk-grill-me-workflow/SKILL.md'),
      'utf8',
    );
    for (const step of [
      'knownDimensions',
      'one question at a time',
      '(Recommended)',
      'write-in',
      '"skipped":true',
      'interview finalize',
      'dk-plan-workflow',
    ])
      expect(skill).toContain(step);
    for (const file of [
      'commands/dk-grill-me.md',
      'skills/dk-autopilot-workflow/SKILL.md',
      'skills/dk-plan-workflow/SKILL.md',
    ]) {
      expect(await readFile(path.join(pluginRoot, file), 'utf8')).toContain('dk-grill-me-workflow');
    }
    expect(files).toContain('skills/dk-plan-workflow/SKILL.md');
    expect(files).toContain('skills/dk-ralplan-workflow/SKILL.md');
    expect(files).toContain('skills/dk-ultragoal-workflow/SKILL.md');
    expect(files).toContain('skills/dk-autopilot-workflow/SKILL.md');
    expect(files).toContain('skills/dk-team-workflow/SKILL.md');
    expect(files).toContain('skills/dk-ultraqa-workflow/SKILL.md');
    expect(files).toContain('skills/dk-code-review-workflow/SKILL.md');
    expect(files).toContain('skills/dk-ai-slop-cleaner-workflow/SKILL.md');
    expect(files).toContain('skills/dk-visual-ralph-workflow/SKILL.md');
    expect(files).toContain('skills/dk-autoresearch-workflow/SKILL.md');
    expect(files).toContain('skills/dk-git-master-workflow/SKILL.md');
    expect(files).toContain('skills/dk-ask-advisor/SKILL.md');
    expect(files).toContain('skills/dk-hud-monitor/SKILL.md');
    expect(files).toContain('skills/dk-wiki-manager/SKILL.md');
    expect(files).toContain('skills/dk-skill-manager/SKILL.md');
    expect(files).toContain('skills/dk-notifications-guide/SKILL.md');
    expect(files).toContain('skills/dk-migration-guide/SKILL.md');
    expect(files).toContain('output-styles/dk-concise.md');
  });

  it('parses every generated droid and keeps read-only tools bounded', async () => {
    const files = await walk(pluginRoot);
    const droidFiles = files.filter((file) => file.startsWith('droids/'));
    expect(droidFiles).toHaveLength(18);
    for (const file of droidFiles) {
      const parsed = parseDroidMarkdown(await readFile(path.join(pluginRoot, file), 'utf8'));
      const frontmatter: DroidFrontmatter = parsed.frontmatter;
      expect(frontmatter.name).toMatch(/^dk-[a-z0-9-]+$/);
      expect(frontmatter.model).toBe('inherit');
      const readOnly = /read-only role/.test(parsed.body);
      if (readOnly) {
        expect(frontmatter.tools).not.toContain('Edit');
        expect(frontmatter.tools).not.toContain('Write');
        expect(frontmatter.tools).not.toContain('Execute');
      }
    }
  });

  it('registers every documented hook without an unsafe bypass', async () => {
    const hooks = await readJson('hooks/hooks.json');
    expect(Object.keys(hooks)).toEqual([...PLUGIN_HOOK_EVENTS]);
    const serialized = JSON.stringify(hooks);
    expect(serialized).toContain('${DROID_PLUGIN_ROOT}/hooks/dk-hook.mjs');
    expect(serialized).not.toContain('skip-permissions');
    expect(await readFile(path.join(pluginRoot, 'hooks/dk-hook.mjs'), 'utf8')).toContain(
      'process.stdin',
    );
  });

  it('runs the complete CLI from the plugin with no installed packages', async () => {
    const project = await mkdtemp(path.join(tmpdir(), 'dk-bundle-'));
    const runtime = path.join(project, 'dk.mjs');
    await copyFile(path.join(pluginRoot, 'runtime/dk.mjs'), runtime);
    expect(
      execFileSync(process.execPath, [runtime, '--version'], { encoding: 'utf8' }).trim(),
    ).toBe('0.0.0');
    const catalog = JSON.parse(
      execFileSync(process.execPath, [runtime, 'catalog'], { encoding: 'utf8' }),
    ) as { roles: unknown[] };
    expect(catalog.roles).toHaveLength(18);

    expect(() =>
      execFileSync(process.execPath, [runtime, 'unknown'], { encoding: 'utf8' }),
    ).toThrow();

    const hud = JSON.parse(
      execFileSync(process.execPath, [runtime, 'hud', '--project', project, '--json'], {
        encoding: 'utf8',
      }),
    ) as { runCount: number };
    expect(hud.runCount).toBe(0);
    await rm(project, { recursive: true, force: true });
  });

  it('passes the repository manifest verifier', () => {
    const output = execFileSync(
      process.execPath,
      ['scripts/verify-plugin.mjs', 'plugins/droidkit/.factory-plugin/plugin.json'],
      { encoding: 'utf8' },
    );
    expect(output).toContain('plugin manifest valid');
  });
});
