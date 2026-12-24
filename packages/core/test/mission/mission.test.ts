import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MissionRunner,
  NodeMissionStore,
  parseMissionInput,
  type MissionExecutorPort,
  type MissionTaskResult,
} from '../../src/index.js';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'omd-mission-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const MD = [
  '# Delivery',
  '',
  '- [ ] First task',
  '  Do the first thing.',
  '- [ ] Second task',
].join('\n');

const createStore = (root: string): NodeMissionStore =>
  new NodeMissionStore(root, { newMissionId: () => 'm-testmission' });

const completed = (): MissionTaskResult => ({ status: 'completed' });

describe('mission input parsing', () => {
  it('parses an ordered Markdown checklist with continuation prompts', () => {
    const plan = parseMissionInput('markdown', MD);
    expect(plan).toMatchObject({
      title: 'Delivery',
      tasks: [
        { id: 'T001', title: 'First task', prompt: 'First task\nDo the first thing.' },
        { id: 'T002', title: 'Second task', prompt: 'Second task' },
      ],
    });
  });

  it('accepts explicit JSON ids and generates missing ids without collisions', () => {
    const plan = parseMissionInput(
      'json',
      JSON.stringify({
        schemaVersion: 1,
        title: 'JSON mission',
        tasks: [
          { id: 'alpha', title: 'Alpha', prompt: 'A' },
          { title: 'Beta', prompt: 'B' },
        ],
      }),
    );
    expect(plan.tasks.map((task) => task.id)).toEqual(['alpha', 'T001']);
    const collision = parseMissionInput(
      'json',
      JSON.stringify({
        schemaVersion: 1,
        tasks: [{ title: 'Generated first' }, { id: 'T001', title: 'Explicit second' }],
      }),
    );
    expect(collision.tasks.map((task) => task.id)).toEqual(['T002', 'T001']);
  });

  it('rejects checked items, duplicate ids and malformed input', () => {
    expect(() => parseMissionInput('markdown', '- [x] already done')).toThrow(/checked/);
    expect(() =>
      parseMissionInput(
        'json',
        JSON.stringify({
          schemaVersion: 1,
          tasks: [
            { id: 'same', title: 'One' },
            { id: 'same', title: 'Two' },
          ],
        }),
      ),
    ).toThrow(/duplicated/);
    expect(() =>
      parseMissionInput(
        'json',
        JSON.stringify({
          schemaVersion: 1,
          tasks: [
            { id: 'Alpha', title: 'One' },
            { id: 'alpha', title: 'Two' },
          ],
        }),
      ),
    ).toThrow(/case-insensitively/);
    expect(() => parseMissionInput('json', '{')).toThrow(/valid JSON/);
    expect(() => parseMissionInput('markdown', 'no checklist here')).toThrow(/no checklist/);
  });

  it('keeps natural-language colons in Markdown titles', () => {
    const plan = parseMissionInput(
      'markdown',
      ['- [ ] Fix: crash on boot', '- [ ] Fix: hang on exit'].join('\n'),
    );
    expect(plan.tasks).toEqual([
      { id: 'T001', title: 'Fix: crash on boot', prompt: 'Fix: crash on boot' },
      { id: 'T002', title: 'Fix: hang on exit', prompt: 'Fix: hang on exit' },
    ]);
    const explicit = parseMissionInput('markdown', '- [ ] T010: Explicit id');
    expect(explicit.tasks[0]).toMatchObject({ id: 'T010', title: 'Explicit id' });
  });
});

describe('NodeMissionStore', () => {
  it('persists the exact input, ordered tasks and fingerprint', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });

    expect(record).toMatchObject({
      missionId: 'm-testmission',
      title: 'Delivery',
      status: 'planned',
      revision: 1,
    });
    expect(record.input.text).toBe(MD);
    expect(record.tasks.map((task) => task.id)).toEqual(['T001', 'T002']);
    expect(await store.load(record.missionId)).toEqual(record);
    expect((await store.status(record.missionId)).counts.pending).toBe(2);
  });

  it('rejects a tampered input fingerprint and a mismatched parsed plan', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    const file = path.join(root, '.omd', 'missions', record.missionId, 'mission.json');
    const raw = JSON.parse(await readFile(file, 'utf8')) as {
      input: { text: string };
    };
    raw.input.text = `${MD}\n- [ ] Injected`;
    await writeFile(file, `${JSON.stringify(raw)}\n`);

    await expect(store.load(record.missionId)).rejects.toMatchObject({ code: 'state-invalid' });
  });

  it('does not create mission state when a read misses', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    await expect(store.load('m-missing')).rejects.toMatchObject({ code: 'not-found' });
    await expect(store.listIds()).resolves.toEqual([]);
  });

  it('rejects a blank create-time approver without writing state', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    await expect(
      store.create({ name: 'mission.md', text: MD, format: 'markdown', approvedBy: '   ' }),
    ).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(store.listIds()).resolves.toEqual([]);
  });
});

describe('MissionRunner', () => {
  it('requires approval and then executes every pending task in order', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    const executed: string[] = [];
    const executor: MissionExecutorPort = {
      execute: ({ taskId }) => {
        executed.push(taskId);
        return Promise.resolve(completed());
      },
    };
    const runner = new MissionRunner(store, executor);

    await expect(runner.run(record.missionId)).rejects.toMatchObject({ code: 'blocked' });
    await store.approve(record.missionId, 'operator');
    const result = await runner.run(record.missionId);
    expect(result.status).toBe('completed');
    expect(result.executedTaskIds).toEqual(['T001', 'T002']);
    expect(executed).toEqual(['T001', 'T002']);
    expect((await store.load(record.missionId)).tasks.map((task) => task.status)).toEqual([
      'completed',
      'completed',
    ]);
  });

  it('stops at a failed task, records evidence, and never reruns a completed task', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    await store.approve(record.missionId, 'operator');
    const executed: string[] = [];
    const executor: MissionExecutorPort = {
      execute: ({ taskId }) => {
        executed.push(taskId);
        return Promise.resolve(
          taskId === 'T001'
            ? { status: 'failed', exitCode: 1, summary: 'first failed' }
            : completed(),
        );
      },
    };
    const runner = new MissionRunner(store, executor);
    const result = await runner.run(record.missionId);

    expect(result.status).toBe('failed');
    expect(executed).toEqual(['T001']);
    expect((await store.load(record.missionId)).tasks).toMatchObject([
      { id: 'T001', status: 'failed', attempts: 1, exitCode: 1, summary: 'first failed' },
      { id: 'T002', status: 'pending', attempts: 0 },
    ]);
    await store.mark(record.missionId, 'T002', 'completed');
    await store.mark(record.missionId, 'T001', 'completed');
    await expect(store.rerun(record.missionId, 'T001')).rejects.toMatchObject({
      code: 'blocked',
    });
  });

  it('records a cancellation and resumes pending tasks after an explicit run', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    await store.approve(record.missionId, 'operator');
    const controller = new AbortController();
    let startedResolve: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    let calls = 0;
    const executor: MissionExecutorPort = {
      execute: ({ signal }) => {
        calls += 1;
        if (calls > 1) return Promise.resolve(completed());
        startedResolve?.();
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              reject(new Error('stopped'));
            },
            { once: true },
          );
        });
      },
    };
    const runner = new MissionRunner(store, executor, { taskTimeoutMs: 60_000 });
    const pending = runner.run(record.missionId, { signal: controller.signal });
    await started;
    controller.abort();
    const result = await pending;

    expect(result.status).toBe('cancelled');
    expect((await store.load(record.missionId)).tasks[0]?.status).toBe('blocked');
    await store.rerun(record.missionId, 'T001');
    await expect(runner.run(record.missionId)).resolves.toMatchObject({ status: 'completed' });
    expect((await store.load(record.missionId)).tasks).toMatchObject([
      { id: 'T001', status: 'completed', attempts: 2 },
      { id: 'T002', status: 'completed', attempts: 1 },
    ]);
  });

  it('reruns only an explicitly failed task and keeps completed work immutable', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    await store.approve(record.missionId, 'operator');
    const calls: string[] = [];
    const executor: MissionExecutorPort = {
      execute: ({ taskId }) => {
        calls.push(taskId);
        return Promise.resolve(
          taskId === 'T001' && calls.filter((id) => id === 'T001').length === 1
            ? { status: 'blocked' }
            : completed(),
        );
      },
    };
    const runner = new MissionRunner(store, executor);
    await runner.run(record.missionId);
    await store.rerun(record.missionId, 'T001');
    const result = await runner.run(record.missionId);
    expect(result.status).toBe('completed');
    expect(calls).toEqual(['T001', 'T001', 'T002']);
  });

  it('lists a dry run without mutating the record or executing a task', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    let calls = 0;
    const runner = new MissionRunner(store, {
      execute: () => {
        calls += 1;
        return Promise.resolve(completed());
      },
    });

    const result = await runner.run(record.missionId, { dryRun: true });
    expect(result).toMatchObject({
      status: 'planned',
      executedTaskIds: ['T001', 'T002'],
      dryRun: true,
    });
    expect(calls).toBe(0);
    expect(await store.load(record.missionId)).toEqual(record);
  });

  it('writes revision-bound evidence for every attempt', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    await store.approve(record.missionId, 'operator');
    const runner = new MissionRunner(store, { execute: () => Promise.resolve(completed()) });
    await runner.run(record.missionId);
    const evidenceDirectory = path.join(root, '.omd', 'missions', record.missionId, 'evidence');
    expect((await readdir(evidenceDirectory)).sort()).toEqual(['T001-1.json', 'T002-1.json']);
    const evidence = JSON.parse(
      await readFile(path.join(evidenceDirectory, 'T001-1.json'), 'utf8'),
    ) as {
      attempt: number;
      status: string;
      missionId: string;
      taskId: string;
    };
    expect(evidence).toMatchObject({
      missionId: record.missionId,
      taskId: 'T001',
      attempt: 1,
      status: 'completed',
    });
    const completedTask = (await store.load(record.missionId)).tasks[0];
    expect(completedTask?.evidencePath).toBe('evidence/T001-1.json');
  });

  it('marks skipped tasks and rejects unsafe manual transitions', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });

    await store.mark(record.missionId, 'T001', 'skipped');
    const finished = await store.mark(record.missionId, 'T002', 'completed');
    expect(finished.status).toBe('completed');
    await expect(store.mark(record.missionId, 'T002', 'failed')).rejects.toMatchObject({
      code: 'blocked',
    });
    await expect(store.rerun(record.missionId, 'T002')).rejects.toMatchObject({ code: 'blocked' });
    await expect(store.mark(record.missionId, 'T001', 'pending')).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(store.rerun(record.missionId, 'T001')).resolves.toMatchObject({
      status: 'planned',
    });
    expect((await store.load(record.missionId)).tasks[0]?.status).toBe('pending');
  });

  it('derives the mission status from every task, not from mark order', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });

    await store.mark(record.missionId, 'T001', 'skipped');
    const completed = await store.mark(record.missionId, 'T002', 'completed');
    expect(completed).toMatchObject({ status: 'completed' });
    expect(completed.lastError).toBeUndefined();

    const second = await new NodeMissionStore(root, {
      newMissionId: () => 'm-secondmission',
    }).create({ name: 'mission.md', text: MD, format: 'markdown' });
    const runner = new MissionRunner(store, {
      execute: ({ taskId, attempt }) =>
        Promise.resolve(
          taskId === 'T001' && attempt === 1
            ? { status: 'failed', summary: 'first failed' }
            : completed(),
        ),
    });
    await store.approve(second.missionId, 'operator');
    await runner.run(second.missionId);
    const marked = await store.mark(second.missionId, 'T002', 'skipped');
    expect(marked).toMatchObject({ status: 'failed', lastError: 'failed' });
  });

  it('does not leave a mission running when it refuses an unresolved task', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    await store.approve(record.missionId, 'operator');
    const runner = new MissionRunner(store, {
      execute: () => Promise.resolve({ status: 'failed' }),
    });
    await runner.run(record.missionId);
    await store.mark(record.missionId, 'T002', 'skipped');
    await store.rerun(record.missionId, 'T002');

    const noRun = new MissionRunner(store, { execute: () => Promise.resolve(completed()) });
    await expect(noRun.run(record.missionId)).rejects.toMatchObject({ code: 'blocked' });
    expect(await store.load(record.missionId)).toMatchObject({
      status: 'planned',
      revision: 7,
    });
  });

  it('locks manual mutations against a concurrent runner', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    const lock = await store.acquireLock(record.missionId);
    await expect(store.mark(record.missionId, 'T001', 'skipped')).rejects.toMatchObject({
      code: 'busy',
    });
    await expect(store.approve(record.missionId, 'operator')).rejects.toMatchObject({
      code: 'busy',
    });
    await lock.release();
    await expect(store.mark(record.missionId, 'T001', 'skipped')).resolves.toMatchObject({
      status: 'planned',
    });
  });

  it('binds evidence to the exact mission, task and attempt', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    const at = new Date().toISOString();
    const evidence = {
      schemaVersion: 1 as const,
      missionId: record.missionId,
      taskId: 'T002',
      attempt: 1,
      status: 'completed' as const,
      startedAt: at,
      endedAt: at,
    };
    await expect(store.writeEvidence(record.missionId, 'T001', 1, evidence)).rejects.toMatchObject({
      code: 'invalid-input',
    });
    await expect(
      store.writeEvidence(record.missionId, 'T002', 2, { ...evidence, attempt: 1 }),
    ).rejects.toMatchObject({ code: 'invalid-input' });
  });

  it('settles a running mission when evidence writing fails', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    await store.approve(record.missionId, 'operator');
    const runner = new MissionRunner(store, { execute: () => Promise.resolve(completed()) });
    vi.spyOn(store, 'writeEvidence').mockRejectedValueOnce(new Error('disk full'));

    await expect(runner.run(record.missionId)).rejects.toThrow('disk full');
    expect(await store.load(record.missionId)).toMatchObject({
      status: 'blocked',
      lastError: 'blocked',
      tasks: [
        { id: 'T001', status: 'blocked', summary: 'mission run stopped unexpectedly' },
        { id: 'T002', status: 'pending' },
      ],
    });
  });

  it('reports a held mission lock and releases it for the next runner', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    await store.approve(record.missionId, 'operator');
    const runner = new MissionRunner(store, { execute: () => Promise.resolve(completed()) });
    const lock = await store.acquireLock(record.missionId);

    await expect(runner.run(record.missionId)).rejects.toMatchObject({ code: 'busy' });
    await lock.release();
    await expect(runner.run(record.missionId)).resolves.toMatchObject({ status: 'completed' });
  });

  it('fails a mission whose task exceeds its deadline', async () => {
    const root = await tempRoot();
    const store = createStore(root);
    const record = await store.create({ name: 'mission.md', text: MD, format: 'markdown' });
    await store.approve(record.missionId, 'operator');
    const executor: MissionExecutorPort = {
      execute: () => new Promise(() => undefined),
    };
    const runner = new MissionRunner(store, executor, { taskTimeoutMs: 100 });
    const result = await runner.run(record.missionId);
    expect(result.status).toBe('failed');
    expect((await store.load(record.missionId)).lastError).toBe('timeout');
    expect((await store.load(record.missionId)).tasks[0]).toMatchObject({
      status: 'failed',
      summary: 'mission task timed out',
    });
  });
});
