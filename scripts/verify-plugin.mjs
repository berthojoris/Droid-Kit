import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const manifestPath = resolve(process.argv[2] ?? 'plugins/oh-my-droid/.factory-plugin/plugin.json');

function fail(message) {
  process.stderr.write(`plugin verification failed: ${message}\n`);
  process.exitCode = 1;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

try {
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
