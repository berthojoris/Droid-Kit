import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import {
  EvidenceRegistry,
  NodeEvidenceFs,
  NodeGoalStore,
  NodeLockFs,
  RunCancelStore,
  cancelReasonSchema,
  goalArtifacts,
  goalIdSchema,
  goalRecordSchema,
  goalStatusView,
  lockRecordSchema,
  runIdSchema,
  snapshotSchema,
  type CancelRequest,
  type GoalStatusView,
  type RunStatus,
  type TaskStatus,
} from '@droidkit/core';

import type { CliIo } from './plan-card.js';

const STATE_DIRECTORY = '.dk';
const RUNS_DIRECTORY = 'runs';
const GOALS_DIRECTORY = 'goals';
const SNAPSHOT_FILE = 'snapshot.json';
const LOCK_FILE = 'run.lock';
const CLOCK = { now: (): Date => new Date() };

type OperatorErrorCode =
  | 'invalid-input'
  | 'not-found'
  | 'ambiguous'
  | 'state-invalid'
  | 'io'
  | 'blocked'
  | 'busy'
  | 'cancelled';

interface OperatorErrorOptions {
  readonly candidates?: readonly string[];
}

class OperatorError extends Error {
  readonly code: OperatorErrorCode;
  readonly candidates: readonly string[] | undefined;

  constructor(code: OperatorErrorCode, message: string, options: OperatorErrorOptions = {}) {
    super(message);
    this.name = 'OperatorError';
    this.code = code;
    this.candidates = options.candidates;
  }
}

const fail = (io: CliIo, json: boolean, command: string, error: OperatorError): number => {
  if (json) {
    io.writeErr(
      `${JSON.stringify({
        schemaVersion: 1,
        error: {
          code: error.code,
          message: error.message,
          ...(error.candidates === undefined ? {} : { candidates: error.candidates }),
        },
      })}\n`,
    );
  } else {
    io.writeErr(`dk ${command}: ${error.message}\n`);
  }
  switch (error.code) {
    case 'invalid-input':
      return 2;
    case 'not-found':
    case 'blocked':
      return 3;
    case 'ambiguous':
      return 7;
    case 'busy':
      return 7;
    case 'cancelled':
      return 4;
    case 'state-invalid':
    case 'io':
      return 1;
  }
};

const asOperatorError = (error: unknown, fallback: string): OperatorError => {
  if (error instanceof OperatorError) return error;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (
      code === 'not-found' ||
      code === 'goal-missing' ||
      code === 'invalid-input' ||
      code === 'state-invalid' ||
      code === 'io' ||
      code === 'blocked' ||
      code === 'cancelled'
    ) {
      return new OperatorError(
        code === 'goal-missing'
          ? 'not-found'
          : code === 'invalid-input'
            ? 'invalid-input'
            : code === 'cancelled'
              ? 'cancelled'
              : code === 'blocked'
                ? 'blocked'
                : code === 'io'
                  ? 'io'
                  : 'state-invalid',
        fallback,
      );
    }
  }
  return new OperatorError('io', fallback);
};

interface ParsedOptions {
  readonly project: string;
  readonly json: boolean;
  readonly authorize: boolean;
  readonly reason: string | undefined;
  readonly run: string | undefined;
  readonly goal: string | undefined;
  readonly positionals: readonly string[];
}

const VALUE_FLAGS = new Set(['--project', '--reason', '--run', '--goal']);
const BOOLEAN_FLAGS = new Set(['--json', '--authorize', '--help']);

const parseOptions = (
  args: readonly string[],
  allowedValues: ReadonlySet<string>,
  allowedBooleans: ReadonlySet<string>,
  maxPositionals = 1,
): ParsedOptions | { readonly help: true } | { readonly error: string } => {
  const values = new Map<string, string>();
  const seen = new Set<string>();
  let json = false;
  let authorize = false;
  let help = false;
  const positionals: string[] = [];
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
      if (!allowedBooleans.has(argument)) return { error: `unknown argument ${argument}` };
      if (argument === '--json') json = true;
      if (argument === '--authorize') authorize = true;
      if (argument === '--help') help = true;
      continue;
    }
    if (!VALUE_FLAGS.has(argument) || !allowedValues.has(argument)) {
      return { error: `unknown argument ${argument}` };
    }
    const value = args[index + 1];
    if (value === undefined || value.length === 0 || value.startsWith('--')) {
      return { error: `missing value for ${argument}` };
    }
    values.set(argument, value);
    index += 1;
  }
  if (positionals.length > maxPositionals) {
    return { error: 'too many positional arguments' };
  }
  if (values.has('--run') && values.has('--goal')) {
    return { error: '--run and --goal are mutually exclusive' };
  }
  if (help) return { help: true };
  return {
    project: values.get('--project') ?? process.cwd(),
    json,
    authorize,
    reason: values.get('--reason'),
    run: values.get('--run'),
    goal: values.get('--goal'),
    positionals,
  };
};

const isInside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return (
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

const canonicalProject = async (raw: string): Promise<string> => {
  if (!path.isAbsolute(raw)) {
    throw new OperatorError('invalid-input', 'project path must be absolute');
  }
  let stats;
  try {
    stats = await lstat(raw);
  } catch {
    throw new OperatorError('invalid-input', 'project path cannot be inspected');
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new OperatorError('invalid-input', 'project path must be a real directory');
  }
  try {
    const root = await realpath(raw);
    const again = await lstat(root);
    if (!again.isDirectory() || again.isSymbolicLink()) {
      throw new Error('not a directory');
    }
    return root;
  } catch {
    throw new OperatorError('invalid-input', 'project path cannot be resolved');
  }
};

const stateRoot = (project: string): string => path.join(project, STATE_DIRECTORY);

const listDirectories = async (directory: string): Promise<readonly string[]> => {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return [];
    }
    throw new OperatorError('io', 'state directory cannot be read');
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => entry.name);
};

type TargetKind = 'run' | 'goal';
interface Target {
  readonly kind: TargetKind;
  readonly id: string;
}

const assertOptionalStateDirectory = async (project: string, directory: string): Promise<void> => {
  try {
    await safeDirectory(project, directory);
  } catch (error) {
    if (error instanceof OperatorError && error.code === 'not-found') return;
    throw error;
  }
};

const listTargets = async (project: string): Promise<readonly Target[]> => {
  const root = stateRoot(project);
  await assertOptionalStateDirectory(project, root);
  await assertOptionalStateDirectory(project, path.join(root, RUNS_DIRECTORY));
  await assertOptionalStateDirectory(project, path.join(root, GOALS_DIRECTORY));
  const runNames = await listDirectories(path.join(root, RUNS_DIRECTORY));
  const goalNames = await listDirectories(path.join(root, GOALS_DIRECTORY));
  const targets: Target[] = [];
  for (const name of runNames) {
    if (runIdSchema.safeParse(name).success) targets.push({ kind: 'run', id: name });
  }
  for (const name of goalNames) {
    if (goalIdSchema.safeParse(name).success) targets.push({ kind: 'goal', id: name });
  }
  return targets;
};

const resolveTarget = async (
  project: string,
  input: string | undefined,
  kind: TargetKind | undefined,
): Promise<Target> => {
  const targets = (await listTargets(project)).filter(
    (target) => kind === undefined || target.kind === kind,
  );
  if (input === undefined) {
    if (targets.length === 0) {
      throw new OperatorError('not-found', `no ${kind ?? 'run or goal'} state was found`);
    }
    if (targets.length > 1) {
      throw new OperatorError('ambiguous', 'more than one run or goal is available', {
        candidates: targets.map((target) => `${target.kind}:${target.id}`),
      });
    }
    const only = targets[0];
    if (only === undefined) throw new OperatorError('not-found', 'no state was found');
    return only;
  }
  const exact = targets.filter((target) => target.id === input);
  if (exact.length === 1) {
    const found = exact[0];
    if (found === undefined) throw new OperatorError('not-found', 'state was not found');
    return found;
  }
  const matching = targets.filter((target) => target.id.startsWith(input));
  if (matching.length === 1) {
    const found = matching[0];
    if (found === undefined) throw new OperatorError('not-found', 'state was not found');
    return found;
  }
  if (matching.length === 0) {
    throw new OperatorError('not-found', `no state matches ${input}`);
  }
  throw new OperatorError('ambiguous', `${input} matches more than one state`, {
    candidates: matching.map((target) => `${target.kind}:${target.id}`),
  });
};

const safeDirectory = async (project: string, directory: string): Promise<string> => {
  let stats;
  try {
    stats = await lstat(directory);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      throw new OperatorError('not-found', 'state directory was not found');
    }
    throw new OperatorError('io', 'state directory cannot be inspected');
  }
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new OperatorError('state-invalid', 'state path is not a real directory');
  }
  let real: string;
  try {
    const root = await realpath(project);
    real = await realpath(directory);
    if (!isInside(root, real)) {
      throw new OperatorError('state-invalid', 'state path resolves outside the project');
    }
  } catch (error) {
    if (error instanceof OperatorError) throw error;
    throw new OperatorError('state-invalid', 'state path cannot be resolved');
  }
  return real;
};

const assertRegularStateFile = async (file: string, label: string): Promise<void> => {
  let stats;
  try {
    stats = await lstat(file);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return;
    }
    throw new OperatorError('io', `${label} cannot be inspected`);
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new OperatorError('state-invalid', `${label} is not a regular file`);
  }
};

const readStateText = async (file: string, label: string): Promise<string | undefined> => {
  let stats;
  try {
    stats = await lstat(file);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return undefined;
    }
    throw new OperatorError('io', `${label} cannot be inspected`);
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new OperatorError('state-invalid', `${label} is not a regular file`);
  }
  try {
    return await readFile(file, 'utf8');
  } catch {
    throw new OperatorError('io', `${label} cannot be read`);
  }
};

const parseJson = (text: string, label: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new OperatorError('state-invalid', `${label} is not valid JSON`);
  }
};

interface LockStatus {
  readonly state: 'active' | 'expired';
  readonly ownerId: string;
  readonly hostname: string;
  readonly pid: number;
  readonly fencingToken: number;
  readonly acquiredAt: string;
  readonly expiresAt: string;
}

interface RunOperatorStatus {
  readonly schemaVersion: 1;
  readonly kind: 'run';
  readonly runId: string;
  readonly status: RunStatus;
  readonly planRevision: number;
  readonly snapshot: {
    readonly revision: number;
    readonly lastEventHash: string;
    readonly generatedAt: string;
  };
  readonly tasks: {
    readonly total: number;
    readonly completed: number;
    readonly active: number;
    readonly blocked: number;
    readonly failed: number;
    readonly pending: number;
    readonly cancelled: number;
    readonly superseded: number;
  };
  readonly evidenceCount: number;
  readonly agentCount: number;
  readonly lock: LockStatus | { readonly state: 'none' } | { readonly state: 'invalid' };
  readonly cancel: CancelRequest | null;
  readonly cancelState: 'none' | 'present' | 'invalid';
  readonly warnings: readonly string[];
}

const readRunStatus = async (project: string, runId: string): Promise<RunOperatorStatus> => {
  const runDirectory = await safeDirectory(
    project,
    path.join(stateRoot(project), RUNS_DIRECTORY, runId),
  );
  const snapshotText = await readStateText(path.join(runDirectory, SNAPSHOT_FILE), 'run snapshot');
  if (snapshotText === undefined) {
    throw new OperatorError('not-found', `run ${runId} has no snapshot`);
  }
  const snapshotResult = snapshotSchema.safeParse(parseJson(snapshotText, 'run snapshot'));
  if (!snapshotResult.success) {
    throw new OperatorError('state-invalid', 'run snapshot is invalid');
  }
  const snapshot = snapshotResult.data;
  if (snapshot.runId !== runId || (snapshot.run !== null && snapshot.run.id !== runId)) {
    throw new OperatorError('state-invalid', 'run snapshot belongs to another run');
  }
  if (snapshot.tasks.some((task) => task.runId !== runId)) {
    throw new OperatorError('state-invalid', 'run snapshot contains a foreign task');
  }

  const warnings: string[] = [];
  let lock: RunOperatorStatus['lock'] = { state: 'none' };
  const lockText = await readStateText(path.join(runDirectory, LOCK_FILE), 'run lock');
  if (lockText !== undefined) {
    const result = lockRecordSchema.safeParse(parseJson(lockText, 'run lock'));
    if (!result.success || result.data.runId !== runId) {
      lock = { state: 'invalid' };
      warnings.push('the run lock is invalid');
    } else {
      const record = result.data;
      const expired = Date.parse(record.expiresAt) <= CLOCK.now().getTime();
      lock = {
        state: expired ? 'expired' : 'active',
        ownerId: record.ownerId,
        hostname: record.hostname,
        pid: record.pid,
        fencingToken: record.fencingToken,
        acquiredAt: record.acquiredAt,
        expiresAt: record.expiresAt,
      };
      if (expired) warnings.push('the run lock has expired');
    }
  }

  let cancel: CancelRequest | null = null;
  let cancelState: RunOperatorStatus['cancelState'];
  try {
    await assertRegularStateFile(path.join(runDirectory, 'cancel.intent'), 'cancel intent');
    await assertRegularStateFile(path.join(runDirectory, 'cancel.json'), 'cancel record');
    cancel =
      (await new RunCancelStore({
        runRoot: runDirectory,
        runId,
        fs: new NodeLockFs(),
        clock: CLOCK,
      }).read()) ?? null;
    cancelState = cancel === null ? 'none' : 'present';
  } catch (error) {
    if (error instanceof OperatorError) throw error;
    cancelState = 'invalid';
    warnings.push('cancel state is invalid');
  }

  const count = (status: TaskStatus): number =>
    snapshot.tasks.filter((task) => task.status === status).length;
  const status = snapshot.run?.status ?? 'created';
  const pending = count('pending') + count('ready');
  if (snapshot.run === null) warnings.push('the snapshot has no projected run');
  if (cancel !== null) warnings.push('a stop intent is recorded');
  if (lock.state === 'none' && ['executing', 'verifying', 'reviewing-code'].includes(status)) {
    warnings.push('the run is active but no lock is recorded');
  }
  const tasks = {
    total: snapshot.tasks.length,
    completed: count('completed'),
    active: count('leased') + count('running') + count('reported') + count('validating'),
    blocked: count('blocked'),
    failed: count('failed'),
    pending,
    cancelled: count('cancelled'),
    superseded: count('superseded'),
  };
  if (tasks.active > 0 && (status === 'completed' || status === 'cancelled')) {
    warnings.push('a terminal run still has active tasks');
  }

  return {
    schemaVersion: 1,
    kind: 'run',
    runId,
    status,
    planRevision: snapshot.run?.planRevision ?? 0,
    snapshot: {
      revision: snapshot.revision,
      lastEventHash: snapshot.lastEventHash,
      generatedAt: snapshot.generatedAt,
    },
    tasks,
    evidenceCount: snapshot.evidenceIds.length,
    agentCount: snapshot.agentIds.length,
    lock,
    cancel,
    cancelState,
    warnings,
  };
};

interface GoalOperatorStatus extends GoalStatusView {
  readonly schemaVersion: 1;
  readonly kind: 'goal';
  readonly runId: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly completed: boolean;
  readonly verified: true;
}

const readGoalStatus = async (project: string, goalId: string): Promise<GoalOperatorStatus> => {
  const artifacts = goalArtifacts(project, goalId);
  await safeDirectory(project, artifacts.directory);
  const recordText = await readStateText(artifacts.recordPath, 'goal record');
  if (recordText === undefined) {
    throw new OperatorError(
      'state-invalid',
      `goal ${goalId} has no root projection; read-only status will not repair it`,
    );
  }
  const recordResult = goalRecordSchema.safeParse(parseJson(recordText, 'goal record'));
  if (!recordResult.success) {
    throw new OperatorError('state-invalid', 'goal record is invalid');
  }
  const runId = recordResult.data.runId;
  const registry = new EvidenceRegistry({
    root: path.join(stateRoot(project), RUNS_DIRECTORY, runId),
    artifactRoot: project,
    fs: new NodeEvidenceFs(),
  });
  const store = new NodeGoalStore(project, {
    evidence: registry,
    repairProjection: false,
    clock: CLOCK,
  });
  let goal;
  try {
    goal = await store.load(goalId);
  } catch (error) {
    if (error instanceof OperatorError) throw error;
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    if (code === 'goal-missing')
      throw new OperatorError('not-found', `goal ${goalId} was not found`);
    if (code === 'io') throw new OperatorError('io', 'goal state could not be read');
    throw new OperatorError('state-invalid', 'goal state could not be verified');
  }
  return {
    ...goalStatusView(goal),
    schemaVersion: 1,
    kind: 'goal',
    runId: goal.runId,
    title: goal.title,
    updatedAt: goal.updatedAt,
    completed: goal.completion !== undefined,
    verified: true,
  };
};

type StatusDocument = RunOperatorStatus | GoalOperatorStatus;

const writeStatus = (status: StatusDocument, json: boolean, io: CliIo): void => {
  if (json) {
    io.writeOut(`${JSON.stringify(status, null, 2)}\n`);
    return;
  }
  if (status.kind === 'run') {
    io.writeOut(`run ${status.runId}\n`);
    io.writeOut(`status: ${status.status}\n`);
    io.writeOut(
      `tasks: ${String(status.tasks.completed)}/${String(status.tasks.total)} completed, ${String(status.tasks.active)} active, ${String(status.tasks.pending)} pending\n`,
    );
    io.writeOut(`snapshot: revision ${String(status.snapshot.revision)}\n`);
    io.writeOut(
      `lock: ${status.lock.state}${status.lock.state === 'none' || status.lock.state === 'invalid' ? '' : ` (owner ${status.lock.ownerId}, expires ${status.lock.expiresAt})`}\n`,
    );
    io.writeOut(
      `cancel: ${status.cancelState === 'invalid' ? 'invalid' : status.cancel === null ? 'none' : status.cancel.reason}\n`,
    );
    for (const warning of status.warnings) io.writeOut(`warning: ${warning}\n`);
    return;
  }
  io.writeOut(`goal ${status.goalId}\n`);
  io.writeOut(`status: ${status.status}\n`);
  io.writeOut(
    `tasks: ${String(status.completedTasks)}/${String(status.totalTasks)} completed, ${String(status.pendingTasks)} pending, ${String(status.blockedTasks)} blocked\n`,
  );
  io.writeOut(`ready: ${status.readyTaskIds.join(', ') || 'none'}\n`);
  io.writeOut(`verified: ${String(status.verified)}\n`);
};

const statusCommand = async (args: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseOptions(
    args,
    new Set(['--project', '--run', '--goal']),
    new Set(['--json', '--help']),
  );
  if ('help' in parsed) {
    io.writeOut(
      [
        'Usage: omd status [run-id|goal-id] [--project <absolute-path>] [options]',
        '',
        'Read a run snapshot or verified goal status without mutating state.',
        '',
        'Options:',
        '  --run <id>       Select a run explicitly',
        '  --goal <id>      Select a goal explicitly',
        '  --json           Print JSON to stdout',
        '  --help           Show this help',
        '',
      ].join('\n'),
    );
    return 0;
  }
  if ('error' in parsed) {
    return fail(
      io,
      args.includes('--json'),
      'status',
      new OperatorError('invalid-input', parsed.error),
    );
  }
  if ((parsed.run !== undefined || parsed.goal !== undefined) && parsed.positionals.length > 0) {
    return fail(
      io,
      parsed.json,
      'status',
      new OperatorError(
        'invalid-input',
        'an explicit selector cannot be combined with a positional id',
      ),
    );
  }
  try {
    const project = await canonicalProject(parsed.project);
    const selection = parsed.run ?? parsed.goal ?? parsed.positionals[0];
    const target = await resolveTarget(
      project,
      selection,
      parsed.run === undefined && parsed.goal === undefined
        ? undefined
        : parsed.run === undefined
          ? 'goal'
          : 'run',
    );
    const document =
      target.kind === 'run'
        ? await readRunStatus(project, target.id)
        : await readGoalStatus(project, target.id);
    writeStatus(document, parsed.json, io);
    return 0;
  } catch (error) {
    return fail(io, parsed.json, 'status', asOperatorError(error, 'status could not be read'));
  }
};

interface ResumeDocument {
  readonly schemaVersion: 1;
  readonly kind: 'resume';
  readonly runId: string;
  readonly decision: 'resumable' | 'blocked' | 'busy' | 'cancelled';
  readonly runStatus: RunStatus;
  readonly blockers: readonly string[];
  readonly lock: RunOperatorStatus['lock'];
  readonly cancel: CancelRequest | null;
  readonly cancelState: RunOperatorStatus['cancelState'];
  readonly authorizationRequired: boolean;
  readonly mutated: false;
  readonly note: string;
}

const resumeCommand = async (args: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseOptions(
    args,
    new Set(['--project', '--run']),
    new Set(['--json', '--help', '--authorize']),
  );
  if ('help' in parsed) {
    io.writeOut(
      [
        'Usage: omd resume <run-id> [--project <absolute-path>] [options]',
        '',
        'Classify whether a run is eligible to resume. This command does not dispatch work.',
        '',
        'Options:',
        '  --authorize      Permit a blocked or failed run to be considered resumable',
        '  --json           Print JSON to stdout',
        '  --help           Show this help',
        '',
      ].join('\n'),
    );
    return 0;
  }
  if ('error' in parsed) {
    return fail(
      io,
      args.includes('--json'),
      'resume',
      new OperatorError('invalid-input', parsed.error),
    );
  }
  if (parsed.run !== undefined && parsed.positionals.length > 0) {
    return fail(
      io,
      parsed.json,
      'resume',
      new OperatorError('invalid-input', '--run cannot be combined with a positional id'),
    );
  }
  try {
    const project = await canonicalProject(parsed.project);
    const target = await resolveTarget(project, parsed.run ?? parsed.positionals[0], 'run');
    const run = await readRunStatus(project, target.id);
    const blockers: string[] = [];
    let decision: ResumeDocument['decision'] = 'resumable';
    if (run.cancelState === 'invalid') {
      decision = 'blocked';
      blockers.push('cancel state is invalid and cannot be trusted');
    } else if (run.cancel !== null || run.status === 'cancelled') {
      decision = 'cancelled';
      blockers.push('the run has a stop intent and cannot be resumed');
    } else if (run.status === 'completed') {
      decision = 'blocked';
      blockers.push('the run is completed and is terminal');
    } else if (run.status === 'cancelling') {
      decision = 'busy';
      blockers.push('the run is still cancelling');
    } else if (run.lock.state === 'active') {
      decision = 'busy';
      blockers.push('the run lock is active; another owner is working');
    } else if (run.lock.state === 'expired') {
      decision = 'blocked';
      blockers.push('the run lock is expired and requires ownership recovery');
    } else if (run.lock.state === 'invalid') {
      decision = 'blocked';
      blockers.push('the run lock is invalid and cannot be trusted');
    } else if ((run.status === 'blocked' || run.status === 'failed') && !parsed.authorize) {
      decision = 'blocked';
      blockers.push('a blocked or failed run requires --authorize');
    }
    const document: ResumeDocument = {
      schemaVersion: 1,
      kind: 'resume',
      runId: run.runId,
      decision,
      runStatus: run.status,
      blockers,
      lock: run.lock,
      cancel: run.cancel,
      cancelState: run.cancelState,
      authorizationRequired: run.status === 'blocked' || run.status === 'failed',
      mutated: false,
      note: 'classification only; a runtime must claim the lock, reconcile workers and dispatch eligible work',
    };
    if (parsed.json) {
      io.writeOut(`${JSON.stringify(document, null, 2)}\n`);
    } else {
      io.writeOut(`run ${document.runId}: ${document.decision}\n`);
      io.writeOut(`status: ${document.runStatus}\n`);
      for (const blocker of document.blockers) io.writeOut(`blocker: ${blocker}\n`);
      io.writeOut(`${document.note}\n`);
    }
    switch (decision) {
      case 'resumable':
        return 0;
      case 'cancelled':
        return 4;
      case 'busy':
        return 7;
      case 'blocked':
        return 3;
    }
  } catch (error) {
    return fail(
      io,
      parsed.json,
      'resume',
      asOperatorError(error, 'resume could not be classified'),
    );
  }
};

interface CancelDocument {
  readonly schemaVersion: 1;
  readonly kind: 'cancel';
  readonly runId: string;
  readonly status: 'cancelled';
  readonly cancel: CancelRequest;
  readonly idempotent: boolean;
  readonly workersStopped: number;
  readonly mutated: boolean;
  readonly note: string;
}

const cancelCommand = async (args: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseOptions(
    args,
    new Set(['--project', '--reason', '--run']),
    new Set(['--json', '--help']),
  );
  if ('help' in parsed) {
    io.writeOut(
      [
        'Usage: omd cancel <run-id> [--project <absolute-path>] [options]',
        '',
        'Request cancellation by recording a durable stop intent. Active workers are settled by',
        'their owning runtime; this command never kills unrelated processes.',
        '',
        'Options:',
        '  --reason <text>  Bounded cancellation reason',
        '  --json           Print JSON to stdout',
        '  --help           Show this help',
        '',
      ].join('\n'),
    );
    return 0;
  }
  if ('error' in parsed) {
    return fail(
      io,
      args.includes('--json'),
      'cancel',
      new OperatorError('invalid-input', parsed.error),
    );
  }
  if (parsed.run !== undefined && parsed.positionals.length > 0) {
    return fail(
      io,
      parsed.json,
      'cancel',
      new OperatorError('invalid-input', '--run cannot be combined with a positional id'),
    );
  }
  try {
    const project = await canonicalProject(parsed.project);
    const target = await resolveTarget(project, parsed.run ?? parsed.positionals[0], 'run');
    const run = await readRunStatus(project, target.id);
    if (run.status === 'completed') {
      throw new OperatorError('blocked', 'a completed run cannot be cancelled');
    }
    let reason: string | undefined;
    if (parsed.reason !== undefined) {
      const result = cancelReasonSchema.safeParse(parsed.reason.trim());
      if (!result.success) {
        throw new OperatorError('invalid-input', 'cancel reason is invalid');
      }
      reason = result.data;
    }
    const runDirectory = await safeDirectory(
      project,
      path.join(stateRoot(project), RUNS_DIRECTORY, target.id),
    );
    await assertRegularStateFile(path.join(runDirectory, 'cancel.intent'), 'cancel intent');
    await assertRegularStateFile(path.join(runDirectory, 'cancel.json'), 'cancel record');
    const store = new RunCancelStore({
      runRoot: runDirectory,
      runId: target.id,
      fs: new NodeLockFs(),
      clock: CLOCK,
    });
    const idempotent = run.cancel !== null;
    const cancel =
      run.cancel ??
      (await store.request({
        requestedBy: 'dk-cli',
        ...(reason === undefined ? {} : { reason }),
      }));
    const document: CancelDocument = {
      schemaVersion: 1,
      kind: 'cancel',
      runId: target.id,
      status: 'cancelled',
      cancel,
      idempotent,
      workersStopped: 0,
      mutated: !idempotent,
      note: 'durable stop intent recorded; the owning runtime must settle active workers',
    };
    if (parsed.json) {
      io.writeOut(`${JSON.stringify(document, null, 2)}\n`);
    } else {
      io.writeOut(
        `run ${document.runId}: cancellation recorded${idempotent ? ' (already present)' : ''}\n`,
      );
      io.writeOut(`${document.note}\n`);
    }
    return 0;
  } catch (error) {
    return fail(
      io,
      parsed.json,
      'cancel',
      asOperatorError(error, 'cancellation could not be recorded'),
    );
  }
};

const teamCommand = async (args: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseOptions(args, new Set(['--project']), new Set(['--json', '--help']));
  if ('help' in parsed) {
    io.writeOut(
      [
        'Usage: omd team status|start|resume|shutdown [--project <absolute-path>] [--json]',
        '',
        'The live worker lane is gated by the T032 runtime. These commands are read-only and',
        'report the blocker without starting or stopping a worker.',
        '',
      ].join('\n'),
    );
    return 0;
  }
  if ('error' in parsed) {
    return fail(
      io,
      args.includes('--json'),
      'team',
      new OperatorError('invalid-input', parsed.error),
    );
  }
  const action = parsed.positionals[0];
  if (action === undefined || !['status', 'start', 'resume', 'shutdown'].includes(action)) {
    return fail(io, parsed.json, 'team', new OperatorError('invalid-input', 'unknown team action'));
  }
  try {
    await canonicalProject(parsed.project);
  } catch (error) {
    return fail(io, parsed.json, 'team', asOperatorError(error, 'project path is invalid'));
  }
  const document = {
    schemaVersion: 1,
    kind: 'team',
    action,
    status: 'blocked',
    blockers: ['the live worker runtime is blocked by T032'],
    mutated: false,
  };
  if (parsed.json) {
    io.writeOut(`${JSON.stringify(document, null, 2)}\n`);
  } else {
    io.writeOut(`team ${action}: blocked (live worker runtime is T032)\n`);
  }
  return 3;
};

const goalCommand = async (args: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseOptions(
    args,
    new Set(['--project', '--goal']),
    new Set(['--json', '--help']),
    2,
  );
  if ('help' in parsed) {
    io.writeOut(
      [
        'Usage: omd goal status [goal-id] [--project <absolute-path>] [--json]',
        '',
        'Read a verified goal status. Goal creation, steering and checkpoints use the typed core',
        'API; the CLI does not accept an unvalidated free-form mutation payload.',
        '',
      ].join('\n'),
    );
    return 0;
  }
  if ('error' in parsed) {
    return fail(
      io,
      args.includes('--json'),
      'goal',
      new OperatorError('invalid-input', parsed.error),
    );
  }
  const action = parsed.positionals[0];
  if (action === undefined) {
    return fail(io, parsed.json, 'goal', new OperatorError('invalid-input', 'missing goal action'));
  }
  if (action !== 'status') {
    return fail(
      io,
      parsed.json,
      'goal',
      new OperatorError(
        'blocked',
        'goal mutations require the typed core API; only read-only status is wired',
      ),
    );
  }
  if (parsed.goal !== undefined && parsed.positionals.length > 1) {
    return fail(
      io,
      parsed.json,
      'goal',
      new OperatorError('invalid-input', '--goal cannot be combined with a positional id'),
    );
  }
  try {
    const project = await canonicalProject(parsed.project);
    const target = await resolveTarget(project, parsed.goal ?? parsed.positionals[1], 'goal');
    const document = await readGoalStatus(project, target.id);
    writeStatus(document, parsed.json, io);
    return 0;
  } catch (error) {
    return fail(io, parsed.json, 'goal', asOperatorError(error, 'goal status could not be read'));
  }
};

export const operatorCommand = async (
  argv: readonly string[],
  io: CliIo,
): Promise<number | undefined> => {
  switch (argv[0]) {
    case 'status':
      return statusCommand(argv.slice(1), io);
    case 'resume':
      return resumeCommand(argv.slice(1), io);
    case 'cancel':
      return cancelCommand(argv.slice(1), io);
    case 'team':
      return teamCommand(argv.slice(1), io);
    case 'goal':
    case 'ultragoal':
      return goalCommand(argv.slice(1), io);
    default:
      return undefined;
  }
};
