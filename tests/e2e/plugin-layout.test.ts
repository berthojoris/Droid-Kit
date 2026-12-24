import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const pluginRoot = 'spikes/plugin-poc/omd-poc-marketplace/omd-hello';

function parseJsonObject(raw: string): Record<string, unknown> {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected a JSON object');
  }
  return value as Record<string, unknown>;
}

describe('plugin POC layout', () => {
  it('has a plugin manifest and hook configuration', async () => {
    const manifest = parseJsonObject(
      await readFile(`${pluginRoot}/.factory-plugin/plugin.json`, 'utf8'),
    );
    const hooks = parseJsonObject(await readFile(`${pluginRoot}/hooks/hooks.json`, 'utf8'));

    expect(manifest['name']).toBe('omd-hello');
    expect(Object.keys(hooks)).toEqual(
      expect.arrayContaining([
        'SessionStart',
        'UserPromptSubmit',
        'PreToolUse',
        'PostToolUse',
        'Stop',
      ]),
    );
  });
});
