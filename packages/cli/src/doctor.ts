import { constants } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HOOK_EVENT_NAMES,
  dkConfigSchema,
  runDoctor,
  runProcess,
  type DoctorInput,
  type ProcessResult,
} from '@droidkit/core';
import { selectDroidBackend } from '@droidkit/droid-adapter';

import { emit, emitError, errorMessage, flagValue, hasFlag } from './args.js';
import type { CliIo } from './plan-card.js';

const probe = async (
  command: string,
  args: readonly string[],
  cwd: string,
  timeoutMs = 20_000,
): Promise<ProcessResult | undefined> => {
  try {
    return await runProcess({ command, args, cwd, timeoutMs });
  } catch {
    return undefined;
  }
};

const succeeded = (result: ProcessResult | undefined): result is ProcessResult =>
  result?.status === 'exited' && result.code === 0;

const readJson = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(file, 'utf8')) as unknown;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Model ids from the `Available Models:` block of `droid exec --help`. */
export const parseModelCatalog = (help: string): string[] => {
  const lines = help.replaceAll('\r\n', '\n').split('\n');
  const start = lines.findIndex((line) => line.trim() === 'Available Models:');
  if (start < 0) return [];
  const models: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const id = /^ {2}([a-z0-9][A-Za-z0-9._-]*) {2,}\S/.exec(line)?.[1];
    if (id === undefined) break;
    models.push(id);
  }
  return models;
};

/** Finds an enabled DroidKit row in the `droid plugin list` table. */
export const parseInstalledPlugin = (
  output: string,
): { readonly scope: 'project' | 'user'; readonly version: string } | undefined => {
  for (const line of output.split(/\r?\n/)) {
    const [plugin, status, scope, version] = line.trim().split(/\s+/);
    if (
      plugin?.startsWith('droidkit@') === true &&
      status?.toLowerCase() === 'enabled' &&
      (scope === 'project' || scope === 'user')
    ) {
      return { scope, version: version ?? 'unknown' };
    }
  }
  return undefined;
};

/** The bundled runtime lives in `<plugin>/runtime`; a source checkout uses the generated bundle. */
const findPluginRoot = async (): Promise<string | undefined> => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const candidate of [
    path.resolve(here, '..'),
    path.resolve(here, '..', '..', '..', 'plugins', 'droidkit'),
  ]) {
    try {
      await access(path.join(candidate, '.factory-plugin', 'plugin.json'));
      return candidate;
    } catch {
      // Not a plugin root; try the next layout.
    }
  }
  return undefined;
};

const inspectPlugin = async (
  root: string | undefined,
): Promise<{ readonly manifestValid: boolean; readonly hooks: DoctorInput['hooks'] }> => {
  if (root === undefined) return { manifestValid: false, hooks: { registered: 0, malformed: 0 } };
  let manifestValid: boolean;
  try {
    const manifest = await readJson(path.join(root, '.factory-plugin', 'plugin.json'));
    manifestValid = isRecord(manifest) && manifest['name'] === 'droidkit';
  } catch {
    manifestValid = false;
  }
  try {
    const hooks = await readJson(path.join(root, 'hooks', 'hooks.json'));
    if (!isRecord(hooks)) return { manifestValid, hooks: { registered: 0, malformed: 1 } };
    const known = Object.keys(hooks).filter((name) =>
      (HOOK_EVENT_NAMES as readonly string[]).includes(name),
    );
    const registered = known.filter((name) => Array.isArray(hooks[name])).length;
    return {
      manifestValid,
      hooks: { registered, malformed: Object.keys(hooks).length - registered },
    };
  } catch {
    return { manifestValid, hooks: { registered: 0, malformed: 1 } };
  }
};

const settingsValid = async (file: string): Promise<boolean> => {
  try {
    return dkConfigSchema.safeParse(await readJson(file)).success;
  } catch (error) {
    // Absent settings mean the built-in defaults apply.
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
};

const writable = async (project: string): Promise<boolean> => {
  for (const target of [path.join(project, '.dk'), project]) {
    try {
      await access(target, constants.W_OK);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    }
  }
  return false;
};

/** One read-only headless turn. It spends account usage, so only `--live` runs it. */
const liveSmoke = async (command: string, project: string): Promise<DoctorInput['auth']> => {
  const result = await probe(
    command,
    ['exec', '--output-format', 'json', '--cwd', project, 'Reply with exactly: DK_OK'],
    project,
    120_000,
  );
  if (succeeded(result)) {
    try {
      const parsed = JSON.parse(result.stdout) as unknown;
      if (isRecord(parsed) && parsed['is_error'] === false) return { mode: 'live', status: 'pass' };
    } catch {
      // Falls through to the failure below.
    }
  }
  return {
    mode: 'live',
    status: 'fail',
    message: `droid exec ended with ${result?.status ?? 'spawn failure'} exit=${String(result?.code ?? 'none')}`,
  };
};

export const doctorCommand = async (rest: readonly string[], io: CliIo): Promise<number> => {
  const json = hasFlag(rest, '--json');
  const project = path.resolve(flagValue(rest, '--project') ?? process.cwd());
  const expectedScope = flagValue(rest, '--scope') === 'user' ? 'user' : 'project';
  const command = flagValue(rest, '--droid') ?? 'droid';
  const requestedModel = flagValue(rest, '--model') ?? 'inherit';

  try {
    const [version, help, list, head, plugin, validSettings, canWrite] = await Promise.all([
      probe(command, ['--version'], project),
      probe(command, ['exec', '--help'], project),
      probe(command, ['plugin', 'list'], project),
      probe('git', ['rev-parse', '--verify', 'HEAD'], project),
      findPluginRoot().then(inspectPlugin),
      settingsValid(path.join(project, '.dk', 'settings.json')),
      writable(project),
    ]);
    const cliAvailable = succeeded(version);
    const cliVersion = cliAvailable ? /\d+\.\d+\.\d+/.exec(version.stdout)?.[0] : undefined;
    const models = succeeded(help) ? parseModelCatalog(help.stdout) : [];
    const installed = succeeded(list) ? parseInstalledPlugin(list.stdout) : undefined;
    const backend = selectDroidBackend({ preference: 'auto' });
    const auth: DoctorInput['auth'] =
      hasFlag(rest, '--live') && cliAvailable
        ? await liveSmoke(command, project)
        : { mode: 'skip', status: 'skipped' };

    const report = runDoctor({
      expectedScope,
      cli: {
        available: cliAvailable,
        ...(cliVersion === undefined ? {} : { version: cliVersion }),
      },
      engine: { available: cliAvailable && succeeded(help), backend: 'exec' },
      auth,
      models: {
        available: models.length > 0,
        requested: requestedModel,
        discovered: models,
        ...(models.length > 0 ? {} : { message: 'droid exec --help listed no models' }),
      },
      worktree: succeeded(head)
        ? { available: true }
        : { available: false, message: 'the project needs a Git repository with a commit' },
      hooks: plugin.hooks,
      plugin: {
        manifestValid: plugin.manifestValid,
        installedScope: installed?.scope ?? 'none',
        ...(installed === undefined ? {} : { version: installed.version }),
      },
      settings: { valid: validSettings, path: path.join(project, '.dk', 'settings.json') },
      state: { writable: canWrite },
    });
    emit(
      io,
      json,
      { ...report, preferredBackend: backend.backend, authSource: backend.authSource },
      [
        `dk doctor: ${report.status} installedReady=${String(report.installedReady)} runtimeReady=${String(report.runtimeReady)}`,
        ...report.checks.map((check) => `[${check.status}] ${check.id}: ${check.summary}`),
        ...(report.authSmoke === 'skipped'
          ? ['runtimeReady needs a live turn; run "dk doctor --live" (uses account credits)']
          : []),
        '',
      ].join('\n'),
    );
    return report.installedReady && report.authSmoke !== 'fail' ? 0 : 1;
  } catch (error) {
    emitError(io, json, 'doctor', 'io', errorMessage(error));
    return 1;
  }
};
