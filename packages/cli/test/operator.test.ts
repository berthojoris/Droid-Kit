import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  EvidenceRegistry,
  NodeEvidenceFs,
  NodeGoalStore,
  NodeLockFs,
  RunCancelStore,
  goalArtifacts,
  parsePlanCard,
  snapshotSchema,
  type GoalRecord,
  type PlanCard,
  type Reviewer,
} from '@omd/core';

import { run, type CliIo } from '../src/index.js';

const RUN_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RUN_B = 'aaaaaaaa-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RUN_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const GOAL_ID = 'g-11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-06-01T10:00:00.000Z');
const LATER = '2030-06-01T10:00:00.000Z';
const EARLIER = '2020-06-01T10:00:00.000Z';
const LOCK_OWNER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const LEADER: Reviewer = { identity: 'leader-cli', sessionId: 'sess-leader-cli' };

const roots: string[] = [];

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'omd-cli-operator-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

interface Capture {
  readonly io: CliIo;
  readonly stdout: () => string;
  readonly stderr: () => string;
}

const capture = (): Capture => {
  let out = '';
  let err = '';
  return {
    io: { writeOut: (text) => (out += text), writeErr: (text) => (err += text) },
    stdout: () => out,
    stderr: () => err,
  };
};

const treeDigest = async (root: string): Promise<string> => {
  const directories: string[] = [];
  const files: string[] = [];
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        directories.push(target);
        await walk(target);
      } else if (entry.isFile()) {
        files.push(target);
      }
    }
  };
  await walk(root);
  directories.sort();
  files.sort();
  const hash = createHash('sha256');
  for (const directory of directories) hash.update(`dir:${path.relative(root, directory)}`);
  for (const file of files) {
    hash.update(`file:${path.relative(root, file)}`);
    hash.update(await readFile(file));
  }
  return hash.digest('hex');
};

const taskFor = (runId: string, at: string): unknown => ({
  schemaVersion: 1,
  id: 't001-status',
  runId,
  title: 'Read operator status',
  description: '',
  role: 'executor',
  status: 'running',
  dependencies: [],
  writePaths: [],
  acceptanceCriteria: ['The status is readable.'],
  priority: 1,
  attempts: 1,
  maxAttempts: 3,
  createdAt: at,
  updatedAt: at,
  evidenceIds: [],
});

const seedRun = async (
  root: string,
  runId: string,
  options: {
    readonly status?: 'executing' | 'blocked' | 'failed' | 'completed' | 'cancelled';
    readonly lock?: 'active' | 'expired';
    readonly taskStatus?: 'running' | 'completed' | 'blocked';
    readonly snapshotText?: string;
  } = {},
): Promise<string> => {
  const directory = path.join(root, '.omd', 'runs', runId);
  await mkdir(directory, { recursive: true });
  const task = {
    ...(taskFor(runId, NOW.toISOString()) as Record<string, unknown>),
    status: options.taskStatus ?? 'running',
  };
  const snapshot = snapshotSchema.parse({
    schemaVersion: 1,
    runId,
    revision: 3,
    lastEventHash: 'a'.repeat(64),
    generatedAt: NOW.toISOString(),
    run: {
      id: runId,
      status: options.status ?? 'executing',
      planRevision: 1,
    },
    tasks: [task],
    evidenceIds: [],
    agentIds: [],
  });
  await writeFile(
    path.join(directory, 'snapshot.json'),
    options.snapshotText ?? `${JSON.stringify(snapshot, null, 2)}\n`,
  );
  if (options.lock !== undefined) {
    const acquiredAt = options.lock === 'active' ? NOW.toISOString() : '2019-06-01T10:00:00.000Z';
    const lock = {
      schemaVersion: 1,
      runId,
      ownerId: LOCK_OWNER,
      fencingToken: 1,
      hostname: 'cli-test-host',
      pid: 4242,
      processStartedAt: null,
      acquiredAt,
      heartbeatAt: acquiredAt,
      expiresAt: options.lock === 'active' ? LATER : EARLIER,
    };
    await writeFile(path.join(directory, 'run.lock'), `${JSON.stringify(lock, null, 2)}\n`);
  }
  return directory;
};

const loadCard = async (): Promise<PlanCard> => {
  const text = await readFile(
    path.resolve(process.cwd(), 'docs/evidence/T028/sample-card.json'),
    'utf8',
  );
  return parsePlanCard(JSON.parse(text) as unknown);
};

const seedGoal = async (root: string): Promise<GoalRecord> => {
  const card = await loadCard();
  await mkdir(path.join(root, '.omd', 'runs', card.plan.runId), { recursive: true });
  const registry = new EvidenceRegistry({
    root: path.join(root, '.omd', 'runs', card.plan.runId),
    artifactRoot: root,
    fs: new NodeEvidenceFs(),
  });
  const store = new NodeGoalStore(root, {
    evidence: registry,
    clock: { now: () => NOW },
  });
  return store.create({
    goalId: GOAL_ID,
    runId: card.plan.runId,
    title: 'Operate the goal surface',
    objective: 'Read goal status without mutating the ledger.',
    planCard: card,
    createdBy: LEADER,
    evidenceSource: { revision: 1, lastEventHash: 'b'.repeat(64) },
    tasks: [
      {
        id: 'g001-status',
        title: 'Read goal status',
        objective: 'Expose the verified goal status.',
        role: 'executor',
        dependencies: [],
        writePaths: ['packages/cli/src/plan-card.ts'],
        acceptanceCriteria: ['The CLI reads the goal status.'],
        priority: 1,
        maxAttempts: 3,
      },
    ],
  });
};

const cancelStore = (directory: string, runId: string): RunCancelStore =>
  new RunCancelStore({
    runRoot: directory,
    runId,
    fs: new NodeLockFs(),
    clock: { now: () => NOW },
  });

describe('omd operator CLI', () => {
  it('prints run status as JSON and human text without mutating state', async () => {
    const root = await tempRoot();
    await seedRun(root, RUN_A, {
      lock: 'active',
      taskStatus: 'running',
    });
    const before = await treeDigest(root);

    const json = capture();
    await expect(run(['status', RUN_A, '--project', root, '--json'], json.io)).resolves.toBe(0);
    const status = JSON.parse(json.stdout()) as {
      kind: string;
      runId: string;
      status: string;
      tasks: { total: number; active: number };
      lock: { state: string; ownerId: string };
      cancel: unknown;
      warnings: string[];
    };
    expect(status).toMatchObject({
      kind: 'run',
      runId: RUN_A,
      status: 'executing',
      tasks: { total: 1, active: 1 },
      lock: { state: 'active', ownerId: LOCK_OWNER },
      cancel: null,
      warnings: [],
    });
    expect(json.stderr()).toBe('');
    expect(await treeDigest(root)).toBe(before);

    const human = capture();
    await expect(run(['status', '--project', root], human.io)).resolves.toBe(0);
    expect(human.stdout()).toContain(`run ${RUN_A}`);
    expect(human.stdout()).toContain('lock: active');
  });

  it('rejects ambiguous prefixes and an implicit selection with more than one target', async () => {
    const root = await tempRoot();
    await seedRun(root, RUN_A);
    await seedRun(root, RUN_B);

    const prefix = capture();
    await expect(run(['status', 'aaaaaaaa', '--project', root, '--json'], prefix.io)).resolves.toBe(
      7,
    );
    expect(prefix.stdout()).toBe('');
    expect(JSON.parse(prefix.stderr())).toMatchObject({
      error: {
        code: 'ambiguous',
        candidates: [`run:${RUN_A}`, `run:${RUN_B}`],
      },
    });

    const implicit = capture();
    await expect(run(['status', '--project', root], implicit.io)).resolves.toBe(7);
    expect(implicit.stderr()).toContain('more than one');

    const missing = capture();
    await expect(
      run(['status', 'does-not-exist', '--project', root, '--json'], missing.io),
    ).resolves.toBe(3);
    expect(JSON.parse(missing.stderr())).toMatchObject({ error: { code: 'not-found' } });
  });

  it('reads a verified goal status and does not repair or rewrite its state', async () => {
    const root = await tempRoot();
    const created = await seedGoal(root);
    const before = await treeDigest(root);

    const status = capture();
    await expect(run(['status', GOAL_ID, '--project', root, '--json'], status.io)).resolves.toBe(0);
    const document = JSON.parse(status.stdout()) as {
      kind: string;
      goalId: string;
      runId: string;
      status: string;
      verified: boolean;
      readyTaskIds: string[];
    };
    expect(document).toMatchObject({
      kind: 'goal',
      goalId: GOAL_ID,
      runId: created.runId,
      status: 'active',
      verified: true,
      readyTaskIds: ['g001-status'],
    });
    expect(await treeDigest(root)).toBe(before);

    const direct = capture();
    await expect(
      run(['goal', 'status', GOAL_ID, '--project', root, '--json'], direct.io),
    ).resolves.toBe(0);
    expect(JSON.parse(direct.stdout())).toMatchObject({ goalId: GOAL_ID, verified: true });

    const implicit = capture();
    await expect(run(['status', '--project', root, '--json'], implicit.io)).resolves.toBe(7);
    expect(JSON.parse(implicit.stderr())).toMatchObject({
      error: { code: 'ambiguous' },
    });
    expect(await treeDigest(root)).toBe(before);
  });

  it('uses explicit selectors when a run and a goal are both present', async () => {
    const root = await tempRoot();
    await seedRun(root, RUN_A);
    await seedGoal(root);

    const runStatus = capture();
    await expect(
      run(['status', '--run', RUN_A, '--project', root, '--json'], runStatus.io),
    ).resolves.toBe(0);
    expect(JSON.parse(runStatus.stdout())).toMatchObject({ kind: 'run', runId: RUN_A });

    const goalStatus = capture();
    await expect(
      run(['status', '--goal', GOAL_ID, '--project', root, '--json'], goalStatus.io),
    ).resolves.toBe(0);
    expect(JSON.parse(goalStatus.stdout())).toMatchObject({ kind: 'goal', goalId: GOAL_ID });

    const wrongKind = capture();
    await expect(
      run(['status', '--run', GOAL_ID, '--project', root, '--json'], wrongKind.io),
    ).resolves.toBe(3);
    expect(JSON.parse(wrongKind.stderr())).toMatchObject({ error: { code: 'not-found' } });

    const mixed = capture();
    await expect(
      run(['status', RUN_A, '--run', RUN_A, '--project', root, '--json'], mixed.io),
    ).resolves.toBe(2);
    expect(JSON.parse(mixed.stderr())).toMatchObject({ error: { code: 'invalid-input' } });
  });

  it('refuses to repair a stale goal projection from a read-only status', async () => {
    const root = await tempRoot();
    const created = await seedGoal(root);
    const card = await loadCard();
    const registry = new EvidenceRegistry({
      root: path.join(root, '.omd', 'runs', card.plan.runId),
      artifactRoot: root,
      fs: new NodeEvidenceFs(),
    });
    const store = new NodeGoalStore(root, {
      evidence: registry,
      clock: { now: () => NOW },
    });
    await store.steer({
      goalId: GOAL_ID,
      expectedRevision: created.revision,
      directive: { kind: 'annotate', note: 'status must stay read-only', reason: 'test' },
    });
    const artifacts = goalArtifacts(root, GOAL_ID);
    const revisionOne = await readFile(artifacts.revisionPath(1), 'utf8');
    await writeFile(artifacts.recordPath, revisionOne);
    const before = await treeDigest(root);

    const status = capture();
    await expect(
      run(['goal', 'status', GOAL_ID, '--project', root, '--json'], status.io),
    ).resolves.toBe(1);
    expect(JSON.parse(status.stderr())).toMatchObject({ error: { code: 'state-invalid' } });
    expect(await readFile(artifacts.recordPath, 'utf8')).toBe(revisionOne);
    expect(await treeDigest(root)).toBe(before);
  });

  it('treats a missing goal root projection as invalid state, not a missing goal', async () => {
    const root = await tempRoot();
    await seedGoal(root);
    const artifacts = goalArtifacts(root, GOAL_ID);
    await unlink(artifacts.recordPath);

    const status = capture();
    await expect(
      run(['goal', 'status', GOAL_ID, '--project', root, '--json'], status.io),
    ).resolves.toBe(1);
    expect(JSON.parse(status.stderr())).toMatchObject({ error: { code: 'state-invalid' } });
    expect(await readFile(artifacts.ledgerPath, 'utf8')).toContain('"goalId"');
  });

  it('blocks resume when orphan cancel metadata cannot be trusted', async () => {
    const root = await tempRoot();
    const directory = await seedRun(root, RUN_A, { status: 'blocked' });
    await writeFile(path.join(directory, 'cancel.json'), '{}\n');

    const status = capture();
    await expect(run(['status', RUN_A, '--project', root, '--json'], status.io)).resolves.toBe(0);
    expect(JSON.parse(status.stdout())).toMatchObject({
      cancel: null,
      cancelState: 'invalid',
      warnings: ['cancel state is invalid'],
    });

    const resume = capture();
    await expect(run(['resume', RUN_A, '--project', root, '--json'], resume.io)).resolves.toBe(3);
    expect(JSON.parse(resume.stdout())).toMatchObject({
      decision: 'blocked',
      cancelState: 'invalid',
      blockers: ['cancel state is invalid and cannot be trusted'],
    });
  });

  it('reports an expired lock and refuses to resume it without ownership recovery', async () => {
    const root = await tempRoot();
    await seedRun(root, RUN_B, { status: 'executing', lock: 'expired' });

    const status = capture();
    await expect(run(['status', RUN_B, '--project', root, '--json'], status.io)).resolves.toBe(0);
    expect(JSON.parse(status.stdout())).toMatchObject({
      lock: { state: 'expired' },
      warnings: ['the run lock has expired'],
    });

    const resume = capture();
    await expect(
      run(['resume', RUN_B, '--project', root, '--authorize', '--json'], resume.io),
    ).resolves.toBe(3);
    expect(JSON.parse(resume.stdout())).toMatchObject({
      decision: 'blocked',
      blockers: ['the run lock is expired and requires ownership recovery'],
    });
  });

  it('classifies resume eligibility without changing state', async () => {
    const root = await tempRoot();
    await seedRun(root, RUN_A, { status: 'blocked' });
    const before = await treeDigest(root);

    const denied = capture();
    await expect(run(['resume', RUN_A, '--project', root, '--json'], denied.io)).resolves.toBe(3);
    expect(JSON.parse(denied.stdout())).toMatchObject({
      decision: 'blocked',
      authorizationRequired: true,
      mutated: false,
    });

    const allowed = capture();
    await expect(
      run(['resume', RUN_A, '--project', root, '--authorize', '--json'], allowed.io),
    ).resolves.toBe(0);
    expect(JSON.parse(allowed.stdout())).toMatchObject({
      decision: 'resumable',
      authorizationRequired: true,
      mutated: false,
    });
    expect(await treeDigest(root)).toBe(before);
  });

  it('reports busy locks and durable cancellation as terminal for resume', async () => {
    const root = await tempRoot();
    const activeDirectory = await seedRun(root, RUN_A, {
      status: 'executing',
      lock: 'active',
    });

    const busy = capture();
    await expect(
      run(['resume', RUN_A, '--project', root, '--authorize', '--json'], busy.io),
    ).resolves.toBe(7);
    expect(JSON.parse(busy.stdout())).toMatchObject({
      decision: 'busy',
      lock: { state: 'active' },
    });

    await seedRun(root, RUN_C, { status: 'blocked' });
    await cancelStore(path.join(root, '.omd', 'runs', RUN_C), RUN_C).request({
      requestedBy: 'operator-test',
      reason: 'stop for the test',
    });
    const cancelled = capture();
    await expect(
      run(['resume', RUN_C, '--project', root, '--authorize', '--json'], cancelled.io),
    ).resolves.toBe(4);
    expect(JSON.parse(cancelled.stdout())).toMatchObject({
      decision: 'cancelled',
      cancel: { requestedBy: 'operator-test' },
    });
    expect(activeDirectory).toContain(RUN_A);
  });

  it('writes a durable cancellation marker idempotently and leaves the snapshot intact', async () => {
    const root = await tempRoot();
    const directory = await seedRun(root, RUN_A, { status: 'executing' });
    const snapshotPath = path.join(directory, 'snapshot.json');
    const snapshotBefore = await readFile(snapshotPath, 'utf8');

    const first = capture();
    await expect(
      run(['cancel', RUN_A, '--project', root, '--reason', 'operator request', '--json'], first.io),
    ).resolves.toBe(0);
    const firstDocument = JSON.parse(first.stdout()) as {
      idempotent: boolean;
      mutated: boolean;
      cancel: { requestedBy: string; reason: string };
      workersStopped: number;
    };
    expect(firstDocument).toMatchObject({
      idempotent: false,
      mutated: true,
      workersStopped: 0,
      cancel: { requestedBy: 'omd-cli', reason: 'operator request' },
    });
    expect(await readFile(path.join(directory, 'cancel.intent'), 'utf8')).toBe('');
    expect(await readFile(snapshotPath, 'utf8')).toBe(snapshotBefore);

    const second = capture();
    await expect(run(['cancel', RUN_A, '--project', root, '--json'], second.io)).resolves.toBe(0);
    expect(JSON.parse(second.stdout())).toMatchObject({
      idempotent: true,
      mutated: false,
    });

    await seedRun(root, RUN_C, { status: 'completed' });
    const completed = capture();
    await expect(run(['cancel', RUN_C, '--project', root, '--json'], completed.io)).resolves.toBe(
      3,
    );
    expect(JSON.parse(completed.stderr())).toMatchObject({ error: { code: 'blocked' } });
  });

  it('keeps team mutations and untyped goal mutations blocked', async () => {
    const root = await tempRoot();
    const team = capture();
    await expect(run(['team', 'status', '--project', root, '--json'], team.io)).resolves.toBe(3);
    expect(JSON.parse(team.stdout())).toMatchObject({
      kind: 'team',
      action: 'status',
      status: 'blocked',
      mutated: false,
    });

    const start = capture();
    await expect(run(['team', 'start', '--project', root], start.io)).resolves.toBe(3);
    expect(start.stdout()).toContain('blocked');

    const goal = capture();
    await expect(run(['goal', 'create', '--project', root, '--json'], goal.io)).resolves.toBe(3);
    expect(JSON.parse(goal.stderr())).toMatchObject({ error: { code: 'blocked' } });

    const unknown = capture();
    await expect(run(['team', 'dance', '--project', root], unknown.io)).resolves.toBe(2);
  });

  it('rejects a non-file state path instead of reading through it', async () => {
    const root = await tempRoot();
    const directory = await seedRun(root, RUN_A);
    const snapshotPath = path.join(directory, 'snapshot.json');
    await unlink(snapshotPath);
    await mkdir(snapshotPath);

    const status = capture();
    await expect(run(['status', RUN_A, '--project', root, '--json'], status.io)).resolves.toBe(1);
    expect(JSON.parse(status.stderr())).toMatchObject({
      error: { code: 'state-invalid' },
    });
    expect(status.stdout()).toBe('');
  });

  it('rejects a symlinked runs directory instead of following it', async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    const outsideSnapshot = path.join(outside, 'snapshot.json');
    await writeFile(outsideSnapshot, '{"outside":true}\n');
    await mkdir(path.join(root, '.omd'));
    await symlink(outside, path.join(root, '.omd', 'runs'), 'junction');

    const status = capture();
    await expect(run(['status', RUN_A, '--project', root, '--json'], status.io)).resolves.toBe(1);
    expect(JSON.parse(status.stderr())).toMatchObject({
      error: { code: 'state-invalid' },
    });
    expect(await readFile(outsideSnapshot, 'utf8')).toBe('{"outside":true}\n');
  });

  it('uses JSON errors on stderr and a fixed exit for malformed arguments', async () => {
    const root = await tempRoot();
    const malformed = capture();
    await expect(run(['status', '--project', root, '--wat', '--json'], malformed.io)).resolves.toBe(
      2,
    );
    expect(malformed.stdout()).toBe('');
    expect(JSON.parse(malformed.stderr())).toMatchObject({
      schemaVersion: 1,
      error: { code: 'invalid-input' },
    });

    const help = capture();
    await expect(run(['status', '--help'], help.io)).resolves.toBe(0);
    expect(help.stdout()).toContain('Usage: omd status');

    const helpWithMissingValue = capture();
    await expect(run(['resume', '--run', '--help'], helpWithMissingValue.io)).resolves.toBe(2);
    expect(helpWithMissingValue.stderr()).toContain('missing value for --run');

    const emptySelector = capture();
    await expect(
      run(['status', '--run', '', '--project', root, '--json'], emptySelector.io),
    ).resolves.toBe(2);
    expect(JSON.parse(emptySelector.stderr())).toMatchObject({
      error: { code: 'invalid-input' },
    });

    const badTeamProject = capture();
    await expect(
      run(['team', 'status', '--project', path.join(root, 'missing'), '--json'], badTeamProject.io),
    ).resolves.toBe(2);
    expect(JSON.parse(badTeamProject.stderr())).toMatchObject({
      error: { code: 'invalid-input' },
    });

    const malformedState = await tempRoot();
    await seedRun(malformedState, RUN_A, { snapshotText: '{not json' });
    const corrupt = capture();
    await expect(
      run(['status', RUN_A, '--project', malformedState, '--json'], corrupt.io),
    ).resolves.toBe(1);
    expect(JSON.parse(corrupt.stderr())).toMatchObject({
      error: { code: 'state-invalid' },
    });
  });
});
