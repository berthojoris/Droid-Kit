import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { generatePluginBundle } from '../packages/core/dist/index.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const outputRoot = path.resolve(repoRoot, 'plugins', 'droidkit');

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

const walkFiles = async (directory, prefix = '') => {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const files = [];
  for (const entry of entries) {
    const relative = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory())
      files.push(...(await walkFiles(path.join(directory, entry.name), relative)));
    else if (entry.isFile()) files.push(relative);
  }
  return files;
};

const assertInsideRoot = (relative) => {
  const target = path.resolve(outputRoot, relative);
  if (target !== outputRoot && !target.startsWith(`${outputRoot}${path.sep}`)) {
    throw new Error(`generated path escapes the plugin root: ${relative}`);
  }
  return target;
};

const ensureWritableRoot = async () => {
  try {
    const entries = await readdir(outputRoot);
    if (entries.length === 0) return;
    const manifest = await readJson(path.join(outputRoot, '.factory-plugin', 'plugin.json')).catch(
      () => null,
    );
    if (manifest?.name !== 'droidkit') {
      throw new Error(
        `refusing to overwrite non-generated plugin content at ${outputRoot}; remove it or use a clean checkout`,
      );
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
};

/** Zod's namespace export pulls in every translation; DroidKit reports errors in English only. */
const englishOnlyZod = {
  name: 'english-only-zod',
  setup(context) {
    context.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, (args) => ({
      contents: "export { default as en } from './en.js';",
      resolveDir: path.dirname(args.path),
      loader: 'js',
    }));
  },
};

/** Bundles the compiled CLI; the output must not import anything but Node built-ins. */
const bundleRuntime = async () => {
  const result = await build({
    absWorkingDir: repoRoot,
    entryPoints: ['packages/cli/dist/main.js'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    charset: 'utf8',
    legalComments: 'inline',
    plugins: [englishOnlyZod],
    metafile: true,
    write: false,
  });
  const imports = Object.values(result.metafile.outputs).flatMap((output) => output.imports);
  const external = imports.filter((entry) => !entry.path.startsWith('node:'));
  if (external.length > 0) {
    throw new Error(`runtime has external imports: ${external.map((e) => e.path).join(', ')}`);
  }
  return result.outputFiles[0].text;
};

const thirdPartyNotices = async () => {
  const root = path.join(repoRoot, 'packages', 'core', 'node_modules', 'zod');
  const { version } = await readJson(path.join(root, 'package.json'));
  const license = (await readFile(path.join(root, 'LICENSE'), 'utf8')).replaceAll('\r\n', '\n');
  return `# Third-party notices\n\n\`runtime/dk.mjs\` includes zod ${version}:\n\n${license.trim()}\n`;
};

const main = async () => {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const packageJson = await readJson(path.join(repoRoot, 'package.json'));
  const files = generatePluginBundle({
    version: packageJson.version,
    runtimeSource: await bundleRuntime(),
    thirdPartyNotices: await thirdPartyNotices(),
  });
  const expected = new Map(files.map((file) => [file.path, file.content]));

  if (check) {
    const problems = [];
    for (const [relative, content] of expected) {
      try {
        const actual = await readFile(assertInsideRoot(relative), 'utf8');
        if (actual !== content) problems.push(`differs: ${relative}`);
      } catch (error) {
        if (error.code === 'ENOENT') problems.push(`missing: ${relative}`);
        else throw error;
      }
    }
    for (const stale of (await walkFiles(outputRoot)).filter((file) => !expected.has(file))) {
      problems.push(`stale: ${stale}`);
    }
    if (problems.length > 0) {
      for (const problem of problems) process.stderr.write(`plugin bundle ${problem}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`plugin bundle is current (${expected.size} files)\n`);
    return;
  }

  await ensureWritableRoot();
  const previous = await walkFiles(outputRoot);
  for (const stale of previous.filter((file) => !expected.has(file))) {
    await unlink(assertInsideRoot(stale));
  }
  for (const [relative, content] of expected) {
    const target = assertInsideRoot(relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
  process.stdout.write(`generated ${expected.size} plugin files at ${outputRoot}\n`);
};

try {
  await main();
} catch (error) {
  process.stderr.write(
    `plugin bundle generation failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
