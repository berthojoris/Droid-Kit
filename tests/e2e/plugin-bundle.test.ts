import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { PLUGIN_HOOK_EVENTS, parseDroidMarkdown, type DroidFrontmatter } from '@omd/core';

const pluginRoot = path.resolve('plugins/oh-my-droid');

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

describe('packaged Oh My Droid plugin', () => {
  it('contains a complete native layout with no TypeScript runtime', async () => {
    const files = await walk(pluginRoot);
    expect(files).toContain('.factory-plugin/plugin.json');
    expect(files).toContain('skills/omd-role-guide/SKILL.md');
    expect(files).toContain('skills/omd-design-contract/SKILL.md');
    expect(files).toContain('skills/omd-performance-evaluator/SKILL.md');
    expect(files).toContain('commands/omd-roles.md');
    expect(files).toContain('commands/omd-design.md');
    expect(files).toContain('commands/omd-performance-goal.md');
    expect(files).toContain('hooks/hooks.json');
    expect(files).toContain('hooks/omd-hook.mjs');
    expect(files).toContain('output-styles/omd-evidence.md');
    expect(files).toContain('runtime/omd.mjs');
    expect(files.some((file) => /\.(ts|tsx|mts|cts)$/.test(file))).toBe(false);
  });

  it('has a valid manifest and no case-insensitive surface collisions', async () => {
    const manifest = await readJson('.factory-plugin/plugin.json');
    expect(manifest['name']).toBe('oh-my-droid');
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
      const name = (second ?? '').replace(/\.md$/, '');
      expect(names.has(name.toLowerCase())).toBe(false);
      names.set(name.toLowerCase(), file);
    }
    expect(names.size).toBe(25);
  });

  it('parses every generated droid and keeps read-only tools bounded', async () => {
    const files = await walk(pluginRoot);
    const droidFiles = files.filter((file) => file.startsWith('droids/'));
    expect(droidFiles).toHaveLength(18);
    for (const file of droidFiles) {
      const parsed = parseDroidMarkdown(await readFile(path.join(pluginRoot, file), 'utf8'));
      const frontmatter: DroidFrontmatter = parsed.frontmatter;
      expect(frontmatter.name).toMatch(/^omd-[a-z0-9-]+$/);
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
    expect(serialized).toContain('${DROID_PLUGIN_ROOT}/hooks/omd-hook.mjs');
    expect(serialized).not.toContain('skip-permissions');
    expect(await readFile(path.join(pluginRoot, 'hooks/omd-hook.mjs'), 'utf8')).toContain(
      'process.stdin',
    );
  });

  it('runs the shipped metadata runtime without TypeScript', () => {
    const runtime = path.join(pluginRoot, 'runtime/omd.mjs');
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
  });

  it('passes the repository manifest verifier', () => {
    const output = execFileSync(
      process.execPath,
      ['scripts/verify-plugin.mjs', 'plugins/oh-my-droid/.factory-plugin/plugin.json'],
      { encoding: 'utf8' },
    );
    expect(output).toContain('plugin manifest valid');
  });
});
