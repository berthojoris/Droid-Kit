import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = process.cwd();
const PACKAGES = ['core', 'droid-adapter', 'cli', 'mcp'] as const;

interface ImportRecord {
  readonly packageName: (typeof PACKAGES)[number];
  readonly file: string;
  readonly specifier: string;
}

interface PackageRule {
  readonly forbidden: readonly string[];
  readonly selfImportForbidden?: boolean;
  readonly childProcessFiles?: readonly string[];
}

const RULES: Record<(typeof PACKAGES)[number], PackageRule> = {
  core: {
    forbidden: ['@factory/droid-sdk', '@droidkit/droid-adapter', '@droidkit/cli', '@droidkit/mcp'],
    selfImportForbidden: true,
    childProcessFiles: ['packages/core/src/platform/process.ts'],
  },
  'droid-adapter': { forbidden: ['@droidkit/cli', '@droidkit/mcp'] },
  cli: { forbidden: ['@droidkit/mcp'] },
  mcp: { forbidden: ['@droidkit/cli'] },
};

const IMPORT_PATTERN = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;

const sourceFiles = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await sourceFiles(full)));
    else if (entry.isFile() && /\.(?:ts|mts|js|mjs)$/.test(entry.name)) files.push(full);
  }
  return files;
};

const importsOf = async (file: string): Promise<string[]> => {
  const source = await readFile(file, 'utf8');
  return [...source.matchAll(IMPORT_PATTERN)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  );
};

const collect = async (): Promise<ImportRecord[]> => {
  const records: ImportRecord[] = [];
  for (const packageName of PACKAGES) {
    const root = path.join(REPO_ROOT, 'packages', packageName, 'src');
    let files: string[];
    try {
      files = await sourceFiles(root);
    } catch {
      continue;
    }
    for (const file of files) {
      const relative = path.relative(REPO_ROOT, file).replaceAll('\\', '/');
      for (const specifier of await importsOf(file)) {
        records.push({ packageName, file: relative, specifier });
      }
    }
  }
  return records;
};

const packageOfSpecifier = (specifier: string): string | undefined => {
  const match = /^@droidkit\/([^/]+)/.exec(specifier);
  return match?.[1];
};

const violationsFor = (records: readonly ImportRecord[]): string[] => {
  const violations: string[] = [];
  for (const record of records) {
    const rule = RULES[record.packageName];
    const bare = record.specifier.startsWith('@droidkit/')
      ? record.specifier.split('/').slice(0, 2).join('/')
      : record.specifier;
    if (rule.forbidden.some((entry) => bare === entry || bare.startsWith(`${entry}/`))) {
      violations.push(
        `${record.file}: forbidden import ${record.specifier} from ${record.packageName}`,
      );
    }
    if (
      rule.selfImportForbidden === true &&
      packageOfSpecifier(record.specifier) === record.packageName
    ) {
      violations.push(`${record.file}: package must not import itself`);
    }
    if (record.specifier === 'node:child_process') {
      const allowed = rule.childProcessFiles ?? [];
      if (!allowed.includes(record.file)) {
        violations.push(
          `${record.file}: child_process is only allowed in ${allowed.join(', ') || 'dedicated adapters'}`,
        );
      }
    }
    if (record.specifier.startsWith('.')) {
      const resolved = path.resolve(
        path.dirname(path.join(REPO_ROOT, record.file)),
        record.specifier,
      );
      const packageRoot = path.join(REPO_ROOT, 'packages', record.packageName, 'src');
      const relative = path.relative(packageRoot, resolved);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        violations.push(`${record.file}: relative import escapes the package`);
      }
    }
  }
  return violations;
};

describe('package dependency graph', () => {
  it('has no forbidden package, SDK, child-process or escaping imports', async () => {
    const records = await collect();
    expect(records.length).toBeGreaterThan(0);
    expect(violationsFor(records)).toEqual([]);
  });

  it('detects forbidden directions and escaping relative imports', () => {
    const violations = violationsFor([
      { packageName: 'core', file: 'packages/core/src/bad.ts', specifier: '@factory/droid-sdk' },
      { packageName: 'core', file: 'packages/core/src/bad.ts', specifier: '@droidkit/cli' },
      {
        packageName: 'droid-adapter',
        file: 'packages/droid-adapter/src/bad.ts',
        specifier: '@droidkit/mcp',
      },
      { packageName: 'core', file: 'packages/core/src/bad.ts', specifier: 'node:child_process' },
      {
        packageName: 'core',
        file: 'packages/core/src/bad.ts',
        specifier: '../../../droid-adapter/src/index.js',
      },
    ]);

    expect(violations).toHaveLength(5);
  });
});
