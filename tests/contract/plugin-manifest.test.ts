import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

interface PluginManifest {
  name?: unknown;
  version?: unknown;
  description?: unknown;
}

describe('plugin example contract', () => {
  it('contains the required manifest fields', async () => {
    const raw = await readFile('examples/plugin.example.json', 'utf8');
    const manifest = JSON.parse(raw) as PluginManifest;

    expect(manifest.name).toBe('oh-my-droid');
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(typeof manifest.description).toBe('string');
  });
});
