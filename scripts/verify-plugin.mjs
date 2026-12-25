import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const manifestPath = resolve(process.argv[2] ?? 'plugins/droidkit/.factory-plugin/plugin.json');

function fail(message) {
  process.stderr.write(`plugin verification failed: ${message}\n`);
  process.exitCode = 1;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Every marketplace entry must point at a directory whose manifest carries the same name. */
async function verifyMarketplace(marketplacePath) {
  const marketplace = JSON.parse(await readFile(marketplacePath, 'utf8'));
  if (!isRecord(marketplace) || typeof marketplace.name !== 'string') {
    fail('marketplace name is required');
    return;
  }
  const plugins = Array.isArray(marketplace.plugins) ? marketplace.plugins : [];
  if (plugins.length === 0) fail('marketplace lists no plugin');
  const root = resolve(dirname(marketplacePath), '..');
  for (const plugin of plugins) {
    const target = resolve(root, plugin.source, '.factory-plugin', 'plugin.json');
    const manifest = JSON.parse(await readFile(target, 'utf8'));
    if (manifest.name !== plugin.name) fail(`marketplace entry ${plugin.name} does not match`);
  }
}

try {
  await verifyMarketplace(resolve('.factory-plugin/marketplace.json'));
  const parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!isRecord(parsed)) {
    fail('manifest must be a JSON object');
  } else {
    if (typeof parsed.name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(parsed.name)) {
      fail('manifest name must be kebab-case');
    }
    if (
      typeof parsed.version !== 'string' ||
      !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(parsed.version)
    ) {
      fail('manifest version must be semver');
    }
    if (typeof parsed.description !== 'string' || parsed.description.length === 0) {
      fail('manifest description is required');
    }
    if (process.exitCode === undefined) {
      process.stdout.write(`plugin manifest valid: ${manifestPath}\n`);
    }
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
