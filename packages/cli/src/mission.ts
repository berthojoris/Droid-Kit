import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';

import {
  MISSION_MAX_INPUT_BYTES,
  MissionError,
  MissionRunner,
  NodeMissionStore,
  missionStatusView,
  realPathInside,
  type MissionExecutorPort,
  type MissionInputFormat,
  type MissionStatusView,
} from '@droidkit/core';

import { createDroidExecMissionExecutor } from './mission-exec.js';
import type { CliIo } from './plan-card.js';

const HELP = [
  'Usage: dk mission plan [--project <absolute-path>] --file <path> [options]',
  '       dk mission status [mission-id] [--project <absolute-path>] [--json]',
  '       dk mission approve <mission-id> [--project <absolute-path>] [--json]',
  '       dk mission run <mission-id> [--project <absolute-path>] [--dry-run] [--json]',
  '       dk mission resume <mission-id> [--project <absolute-path>] [--dry-run] [--json]',
  '       dk mission mark <mission-id> --task <id> --status <status> [--project <absolute-path>] [--json]',
  '       dk mission rerun <mission-id> --task <id> [--project <absolute-path>] [--json]',
  '',
  'Options:',
  '  --file <path>       Markdown checklist or strict JSON mission input',
  '  --format <value>    json or markdown (default: infer from the file extension)',
  '  --approve           Approve a mission while planning it',
  '  --dry-run           Show pending tasks without executing or mutating state',
  '  --task <id>         Task id for mark or rerun',
  '  --status <value>    completed, failed, blocked or skipped',
  '  --json              Print structured output',
  '  --help              Show this help',
  '',
  'Uses native `droid exec` (droid login) for live runs; no FACTORY_API_KEY required.',
  '',
].join('\n');

interface ParsedOptions {
  readonly project: string;
  readonly json: boolean;
  readonly file: string | undefined;
  readonly format: MissionInputFormat | undefined;
  readonly approve: boolean;
  readonly dryRun: boolean;
  readonly task: string | undefined;
  readonly status: string | undefined;
  readonly positionals: readonly string[];
}

const VALUE_FLAGS = new Set(['--project', '--file', '--format', '--task', '--status']);
const BOOLEAN_FLAGS = new Set(['--json', '--approve', '--dry-run', '--help']);

const parseOptions = (
  args: readonly string[],
  maxPositionals: number,
): ParsedOptions | { readonly help: true } | { readonly error: string } => {
  const values = new Map<string, string>();
  const seen = new Set<string>();
  const positionals: string[] = [];
  let json = false;
  let approve = false;
  let dryRun = false;
  let help = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === undefined) return { error: 'missing argument' };
    if (argument.length === 0) return { error: 'empty argument' };
    if (!argument.startsWith('--')) {
      positionals.push(argument);
      continue;
    }
    if (seen.has(argument)) return { error: `duplicate flag ${argument}` };
    seen.add(argument);
    if (BOOLEAN_FLAGS.has(argument)) {
      if (argument === '--json') json = true;
      if (argument === '--approve') approve = true;
      if (argument === '--dry-run') dryRun = true;
      if (argument === '--help') help = true;
      continue;
    }
    if (!VALUE_FLAGS.has(argument)) return { error: `unknown argument ${argument}` };
    const value = args[index + 1];
    if (value === undefined || value.length === 0 || value.startsWith('--')) {
      return { error: `missing value for ${argument}` };
    }
    if (values.has(argument)) return { error: `duplicate flag ${argument}` };
    values.set(argument, value);
    index += 1;
  }
  if (positionals.length > maxPositionals) return { error: 'too many positional arguments' };
  if (help) return { help: true };
  const rawFormat = values.get('--format');
  if (rawFormat !== undefined && rawFormat !== 'json' && rawFormat !== 'markdown') {
    return { error: '--format must be json or markdown' };
  }
  return {
    project: values.get('--project') ?? process.cwd(),
    json,
    file: values.get('--file'),
    format: rawFormat,
    approve,
    dryRun,
    task: values.get('--task'),
    status: values.get('--status'),
    positionals,
  };
};

const validateActionOptions = (action: string, parsed: ParsedOptions): MissionError | undefined => {
  const invalid = (flag: string): MissionError =>
    new MissionError('invalid-input', `${flag} is not valid for mission ${action}`);
  if (action === 'plan') {
    if (parsed.positionals.length > 0) return invalid('a mission id');
    if (parsed.dryRun) return invalid('--dry-run');
    if (parsed.task !== undefined) return invalid('--task');
    if (parsed.status !== undefined) return invalid('--status');
    return undefined;
  }
  if (parsed.positionals.length === 0 && action !== 'status') {
    return new MissionError('invalid-input', `mission ${action} requires a mission id`);
  }
  if (parsed.file !== undefined) return invalid('--file');
  if (parsed.format !== undefined) return invalid('--format');
  if (parsed.approve) return invalid('--approve');
  if (action === 'status' || action === 'approve') {
    if (parsed.dryRun) return invalid('--dry-run');
    if (parsed.task !== undefined) return invalid('--task');
    if (parsed.status !== undefined) return invalid('--status');
    return undefined;
  }
  if (action === 'run' || action === 'resume') {
    if (parsed.task !== undefined) return invalid('--task');
    if (parsed.status !== undefined) return invalid('--status');
    return undefined;
  }
  if (action === 'mark') {
    if (parsed.dryRun) return invalid('--dry-run');
    return undefined;
  }
  if (action === 'rerun') {
    if (parsed.dryRun) return invalid('--dry-run');
    if (parsed.status !== undefined) return invalid('--status');
    return undefined;
  }
  return invalid('the action');
};

const canonicalProject = async (raw: string): Promise<string> => {
  if (!path.isAbsolute(raw)) {
    throw new MissionError('invalid-input', 'project path must be absolute');
  }
  let stats;
  try {
    stats = await lstat(raw);
  } catch {
    throw new MissionError('invalid-input', 'project path cannot be inspected');
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new MissionError('invalid-input', 'project path must be a real directory');
  }
  try {
    return await realpath(raw);
  } catch {
    throw new MissionError('invalid-input', 'project path cannot be resolved');
  }
};

const fail = (io: CliIo, json: boolean, error: MissionError): number => {
  const code = error.code;
  if (json) {
    io.writeErr(
      `${JSON.stringify({
        schemaVersion: 1,
        error: {
          code,
          message: error.message,
          ...(error.candidates === undefined ? {} : { candidates: error.candidates }),
        },
      })}\n`,
    );
  } else {
    io.writeErr(`dk mission: ${error.message}\n`);
  }
  switch (code) {
    case 'invalid-input':
      return 2;
    case 'not-found':
    case 'blocked':
      return 3;
    case 'cancelled':
      return 4;
    case 'busy':
    case 'ambiguous':
      return 7;
    case 'state-invalid':
    case 'io':
      return 1;
  }
};

const asMissionError = (error: unknown, fallback: string): MissionError =>
  error instanceof MissionError ? error : new MissionError('io', fallback);

const formatFor = (file: string, explicit: MissionInputFormat | undefined): MissionInputFormat => {
  if (explicit !== undefined) return explicit;
  const extension = path.extname(file).toLowerCase();
  if (extension === '.json') return 'json';
  if (extension === '.md' || extension === '.markdown') return 'markdown';
  throw new MissionError('invalid-input', 'mission input must be .json, .md or .markdown');
};

const readInput = async (
  project: string,
  file: string,
  format: MissionInputFormat | undefined,
): Promise<{
  readonly name: string;
  readonly text: string;
  readonly format: MissionInputFormat;
}> => {
  const candidate = path.isAbsolute(file) ? file : path.resolve(project, file);
  let candidateStats;
  try {
    candidateStats = await lstat(candidate);
  } catch {
    throw new MissionError('not-found', 'mission input file was not found');
  }
  if (!candidateStats.isFile() || candidateStats.isSymbolicLink()) {
    throw new MissionError('invalid-input', 'mission input must be a regular file');
  }
  if (candidateStats.size > MISSION_MAX_INPUT_BYTES) {
    throw new MissionError('invalid-input', 'mission input exceeds the 256 KiB boundary');
  }
  let real: string;
  try {
    real = await realpath(candidate);
  } catch {
    throw new MissionError('io', 'mission input cannot be resolved');
  }
  try {
    await realPathInside(project, real);
  } catch {
    throw new MissionError('invalid-input', 'mission input resolves outside the project');
  }
  let handle;
  try {
    handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new MissionError('invalid-input', 'mission input must be a regular file');
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new MissionError('invalid-input', 'mission input must be a regular file');
    }
    if (stats.size > MISSION_MAX_INPUT_BYTES) {
      throw new MissionError('invalid-input', 'mission input exceeds the 256 KiB boundary');
    }
    const text = await handle.readFile('utf8');
    if (Buffer.byteLength(text, 'utf8') > MISSION_MAX_INPUT_BYTES) {
      throw new MissionError('invalid-input', 'mission input exceeds the 256 KiB boundary');
    }
    return { name: path.basename(real), text, format: formatFor(real, format) };
  } catch (error) {
    if (error instanceof MissionError) throw error;
    throw new MissionError('io', 'mission input cannot be read');
  } finally {
    await handle.close().catch(() => undefined);
  }
};

const resolveMission = async (
  store: NodeMissionStore,
  selector: string | undefined,
): Promise<string> => {
  const ids = await store.listIds();
  if (selector === undefined) {
    if (ids.length === 0) throw new MissionError('not-found', 'no mission state was found');
    if (ids.length > 1) {
      throw new MissionError('ambiguous', 'more than one mission is available', undefined, {
        candidates: ids,
      });
    }
    return ids[0] ?? '';
  }
  if (ids.includes(selector)) return selector;
  const matches = ids.filter((id) => id.startsWith(selector));
  if (matches.length === 0) throw new MissionError('not-found', 'mission was not found');
  if (matches.length > 1) {
    throw new MissionError('ambiguous', 'mission prefix is ambiguous', undefined, {
      candidates: matches,
    });
  }
  return matches[0] ?? '';
};

const printRun = (
  result: {
    readonly view: MissionStatusView;
    readonly dryRun: boolean;
    readonly executedTaskIds: readonly string[];
  },
  json: boolean,
  io: CliIo,
): void => {
  if (json) {
    io.writeOut(
      `${JSON.stringify(
        {
          ...result.view,
          dryRun: result.dryRun,
          executedTaskIds: result.executedTaskIds,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }
  printView(result.view, false, io);
  io.writeOut(
    result.dryRun
      ? `dry run: ${result.executedTaskIds.join(', ')}\n`
      : `executed: ${result.executedTaskIds.join(', ')}\n`,
  );
};

const printView = (view: MissionStatusView, json: boolean, io: CliIo): void => {
  if (json) {
    io.writeOut(`${JSON.stringify(view, null, 2)}\n`);
    return;
  }
  io.writeOut(
    [
      `mission ${view.missionId} ${view.status} revision ${String(view.revision)} approved ${view.approved ? 'yes' : 'no'}`,
      `input ${view.inputFormat} sha256 ${view.inputSha256}`,
      `tasks: ${String(view.counts.completed)} completed, ${String(view.counts.pending)} pending, ${String(view.counts.failed)} failed, ${String(view.counts.blocked)} blocked, ${String(view.counts.skipped)} skipped`,
      ...view.tasks.map(
        (task) => `- [${task.status}] ${task.id} ${task.title} (attempts ${String(task.attempts)})`,
      ),
      '',
    ].join('\n'),
  );
};

const missionCommand = async (args: readonly string[], io: CliIo): Promise<number> => {
  const action = args[0];
  if (action === undefined) {
    io.writeErr('dk mission: missing action\n');
    return 2;
  }
  if (action === '--help' || action === 'help') {
    io.writeOut(HELP);
    return 0;
  }
  const parsed = parseOptions(args.slice(1), 1);
  if ('help' in parsed) {
    io.writeOut(HELP);
    return 0;
  }
  if ('error' in parsed) {
    io.writeErr(`dk mission: ${parsed.error}\n`);
    return 2;
  }
  if (
    action !== 'plan' &&
    action !== 'status' &&
    action !== 'approve' &&
    action !== 'run' &&
    action !== 'resume' &&
    action !== 'mark' &&
    action !== 'rerun'
  ) {
    io.writeErr('dk mission: unknown action\n');
    return 2;
  }
  const invalidOptions = validateActionOptions(action, parsed);
  if (invalidOptions !== undefined) {
    return fail(io, parsed.json, invalidOptions);
  }

  let project: string;
  try {
    project = await canonicalProject(parsed.project);
  } catch (error) {
    return fail(io, parsed.json, asMissionError(error, 'project path is invalid'));
  }
  const store = new NodeMissionStore(project);

  try {
    if (action === 'plan') {
      if (parsed.file === undefined) throw new MissionError('invalid-input', '--file is required');
      const input = await readInput(project, parsed.file, parsed.format);
      const record = await store.create({
        ...input,
        ...(parsed.approve ? { approvedBy: 'dk-cli' } : {}),
      });
      printView(missionStatusView(record), parsed.json, io);
      return 0;
    }

    const id = await resolveMission(store, parsed.positionals[0]);
    if (action === 'status') {
      printView(await store.status(id), parsed.json, io);
      return 0;
    }
    if (action === 'approve') {
      const record = await store.approve(id, 'dk-cli');
      printView(missionStatusView(record), parsed.json, io);
      return 0;
    }
    if (action === 'mark') {
      if (parsed.task === undefined || parsed.status === undefined) {
        throw new MissionError('invalid-input', '--task and --status are required');
      }
      if (!['completed', 'failed', 'blocked', 'skipped'].includes(parsed.status)) {
        throw new MissionError('invalid-input', '--status is not markable');
      }
      const record = await store.mark(
        id,
        parsed.task,
        parsed.status as 'completed' | 'failed' | 'blocked' | 'skipped',
      );
      printView(missionStatusView(record), parsed.json, io);
      return 0;
    }
    if (action === 'rerun') {
      if (parsed.task === undefined) throw new MissionError('invalid-input', '--task is required');
      const record = await store.rerun(id, parsed.task);
      printView(missionStatusView(record), parsed.json, io);
      return 0;
    }

    const executor: MissionExecutorPort = parsed.dryRun
      ? {
          execute: () =>
            Promise.reject(new MissionError('blocked', 'dry-run never invokes an executor')),
        }
      : createDroidExecMissionExecutor();
    const runner = new MissionRunner(store, executor);
    const result = await runner.run(id, { dryRun: parsed.dryRun });
    printRun(result, parsed.json, io);
    return result.status === 'completed' || parsed.dryRun ? 0 : 1;
  } catch (error) {
    return fail(io, parsed.json, asMissionError(error, 'mission command failed'));
  }
};

export const missionCli = (args: readonly string[], io: CliIo): Promise<number> =>
  missionCommand(args, io);
