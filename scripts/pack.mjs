import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const pluginRoot = path.resolve(repoRoot, 'plugins', 'droidkit');

const FORBIDDEN_PATTERNS = [
  /\.env(?:\.|$)/i,
  /\.dk\//i,
  /\.git\//i,
  /\.(?:ts|tsx|mts|cts)$/i,
  /private[_-]?key/i,
];

const walk = async (directory, prefix = '') => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walk(full, relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files.sort();
};

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

const main = async () => {
  const dryRun = process.argv.includes('--dry-run') || true;
  const manifestRaw = await readFile(
    path.join(pluginRoot, '.factory-plugin', 'plugin.json'),
    'utf8',
  );
  const manifest = JSON.parse(manifestRaw);
  const files = await walk(pluginRoot);

  const violations = [];
  const entries = [];
  for (const relative of files) {
    if (FORBIDDEN_PATTERNS.some((pattern) => pattern.test(relative))) {
      violations.push(`forbidden artifact in plugin bundle: ${relative}`);
    }
    const full = path.join(pluginRoot, relative);
    const info = await stat(full);
    const data = await readFile(full);
    entries.push({ path: relative, size: info.size, sha256: sha256(data) });
  }

  const requiredFiles = ['LICENSE', 'NOTICE'];
  for (const req of requiredFiles) {
    try {
      await stat(path.join(repoRoot, req));
    } catch {
      violations.push(`missing required license notice file: ${req}`);
    }
  }

  if (violations.length > 0) {
    for (const violation of violations) {
      process.stderr.write(`pack failed: ${violation}\n`);
    }
    process.exitCode = 1;
    return;
  }

  const report = {
    schemaVersion: 1,
    name: manifest.name,
    version: manifest.version,
    dryRun,
    fileCount: entries.length,
    totalBytes: entries.reduce((sum, entry) => sum + entry.size, 0),
    bundleDigest: sha256(
      entries.map((entry) => `${entry.sha256}  ${entry.path}`).join('\n'),
    ),
    files: entries,
  };

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
};

try {
  await main();
} catch (error) {
  process.stderr.write(
    `pack failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
