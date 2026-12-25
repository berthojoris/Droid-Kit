import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  hookSessionStatePath,
  type AgentSpec,
  type EngineEvent,
  type EnginePort,
  type SessionRef,
} from '@droidkit/core';
import { afterEach, describe, expect, it } from 'vitest';

import { run } from '../src/index.js';
import { extractJsonObject } from '../src/workflow/lane.js';

const TIMEOUT = 240_000;
const SESSION = 'host-session-1';
const roots: string[] = [];

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

const tempRepo = async (): Promise<string> => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'dk-flow-')));
  roots.push(root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'commit.gpgsign', 'false');
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src', 'base.mjs'), 'export const base = 1;\n');
  await writeFile(
    path.join(root, 'check.mjs'),
    "import { existsSync, readFileSync } from 'node:fs';\n" +
      "const bad = ['src/a.txt', 'src/b.txt'].some((f) => existsSync(f) && readFileSync(f, 'utf8').includes('BAD'));\n" +
      'process.exit(bad ? 1 : 0);\n',
  );
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
};

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

type Reply = object | ((spec: AgentSpec, signal: AbortSignal) => Promise<object>);

/** Answers each lane by task id, so a test states exactly what every Droid session returns. */
class ScriptedEngine implements EnginePort {
  readonly backend = 'exec' as const;
  readonly specs: AgentSpec[] = [];
  private readonly sessions = new Map<string, AgentSpec>();

  constructor(private readonly replies: Readonly<Record<string, Reply | readonly Reply[]>>) {}

  discover(): never {
    throw new Error('not used');
  }

  start(spec: AgentSpec): Promise<SessionRef> {
    const id = randomUUID();
    this.specs.push(spec);
    this.sessions.set(id, spec);
    return Promise.resolve({ id, backend: 'exec' });
  }

  resume(ref: SessionRef): Promise<SessionRef> {
    return Promise.resolve(ref);
  }

  interrupt(): Promise<void> {
    return Promise.resolve();
  }

  async *events(ref: SessionRef, signal: AbortSignal): AsyncIterable<EngineEvent> {
    const spec = this.sessions.get(ref.id);
    if (spec === undefined) throw new Error('unknown session');
    const script = this.replies[spec.taskId];
    const turn = this.specs.filter((entry) => entry.taskId === spec.taskId).length - 1;
    const reply = Array.isArray(script)
      ? (script[Math.min(turn, script.length - 1)] as Reply)
      : script;
    if (reply === undefined) throw new Error(`no reply for ${spec.taskId}`);
    const value =
      typeof reply === 'function'
        ? await (reply as (s: AgentSpec, a: AbortSignal) => Promise<object>)(spec, signal)
        : reply;
    const base = { schemaVersion: 1 as const, eventId: randomUUID(), at: new Date().toISOString() };
    yield {
      ...base,
      type: 'message',
      role: 'assistant',
      text: `Result:\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``,
    };
    yield { ...base, eventId: randomUUID(), type: 'result', status: 'pass' };
  }
}

const APPROVALS = {
  'ralplan-architect': { verdict: 'approve', findings: [] },
  'ralplan-critic': { verdict: 'approve', findings: [] },
  'review-code': { lane: 'code', recommendation: 'approve', findings: [] },
  'review-architecture': { lane: 'architecture', status: 'clear', findings: [] },
};

const PLAN = {
  title: 'Add two files',
  summary: 'Adds file a and file b.',
  affectedPaths: [{ path: 'src', change: 'new text files' }],
  dependencyOrder: ['a', 'b'],
  acceptanceCriteria: [{ criterion: 'both exist', verification: 'run check.mjs', kind: 'command' }],
  failureAndRollback: 'Delete the branch.',
  risks: [{ risk: 'none known', mitigation: 'review' }],
  complexity: 'low',
  nonGoals: [],
  assumptions: [],
};
const CHECKS = { final: [['node', 'check.mjs']] };
const task = (id: string, file: string, dependencies: string[] = []) => ({
  id,
  title: `Add ${file}`,
  objective: `Create src/${file}`,
  dependencies,
  writePaths: [`src/${file}`],
  acceptanceCriteria: [`src/${file} exists`],
});
const GOAL = {
  title: 'Two files',
  objective: 'Create both files.',
  tasks: [task('T1', 'a.txt'), task('T2', 'b.txt', ['T1'])],
  invariants: [{ invariant: 'base stays unchanged', source: 'user' }],
};

interface Outcome {
  readonly code: number;
  readonly out: Record<string, never> & Record<string, unknown>;
  readonly error: { code: string; message: string; candidates?: string[] } | undefined;
}

const harness = (root: string, engine: EnginePort = new ScriptedEngine(APPROVALS)) => {
  let inputs = 0;
  const dk = async (command: string, input?: unknown): Promise<Outcome> => {
    const argv = [...command.split(' '), '--project', root];
    if (input !== undefined) {
      const file = path.join(root, '.git', `input-${String((inputs += 1))}.json`);
      await writeFile(file, JSON.stringify(input));
      argv.push(command.startsWith('autopilot') ? '--checks' : '--input', file);
    }
    let stdout = '';
    let stderr = '';
    const code = await run(
      argv,
      { writeOut: (text) => (stdout += text), writeErr: (text) => (stderr += text) },
      { engine: () => engine },
    );
    return {
      code,
      out: (stdout.startsWith('{') ? JSON.parse(stdout) : {}) as Outcome['out'],
      error: stderr.startsWith('{')
        ? (JSON.parse(stderr) as { error: Outcome['error'] }).error
        : undefined,
    };
  };
  const ok = async (command: string, input?: unknown): Promise<Record<string, unknown>> => {
    const result = await dk(command, input);
    expect(result.error).toBeUndefined();
    expect(result.code).toBe(0);
    return result.out;
  };
  return { dk, ok };
};

type Harness = ReturnType<typeof harness>;

const finishInterview = async ({ ok }: Harness, runId: string): Promise<string> => {
  const started = await ok(`interview start --run ${runId}`, {
    profile: 'quick',
    brief: 'Add two text files.',
    repoFacts: ['src holds the sources'],
  });
  const id = String(started['interviewId']);
  let view = started;
  for (let round = 0; view['status'] === 'asking' && round < 5; round += 1) {
    const question = view['question'] as { dimension: string };
    view = await ok(`interview answer --run ${runId} --interview ${id}`, {
      answer: 'Clear answer.',
      clarityUpdates: [{ dimension: question.dimension, clarity: 1 }],
    });
  }
  expect(view['status']).toBe('ready');
  const done = await ok(`interview finalize --run ${runId} --interview ${id}`, {
    acceptanceCriteria: ['both files exist'],
  });
  expect(done['status']).toBe('complete');
  return id;
};

const approvedPlan = async (flow: Harness, runId: string, interviewId: string): Promise<string> => {
  const { ok } = flow;
  const plan = await ok(`plan create --run ${runId} --interview ${interviewId}`, PLAN);
  const planId = String(plan['planId']);
  await ok(`ralplan start --plan ${planId}`);
  await ok(`ralplan review --plan ${planId} --verdict approve`);
  const reviewed = await ok(`ralplan run --plan ${planId}`);
  expect(reviewed['status']).toBe('awaiting-final');
  const approved = await ok(`ralplan review --plan ${planId} --verdict approve`);
  expect(approved['executionAuthorized']).toBe(true);
  return planId;
};

const readBinding = async (root: string, session: string) =>
  JSON.parse(await readFile(hookSessionStatePath(root, session), 'utf8')) as {
    status: string;
    pendingTasks: number;
    cancelled: boolean;
  };

const writer =
  (file: string, content: string): Reply =>
  async (spec) => {
    await writeFile(path.join(spec.cwd, 'src', file), content);
    return { status: 'done', summary: `wrote ${file}` };
  };

describe('dk workflow', () => {
  it(
    'grills only on open decisions and accepts a write-in after a skip',
    async () => {
      const { ok } = harness(await tempRepo());
      const run = String((await ok('run start --session ' + SESSION))['runId']);
      const start = await ok('interview start --run ' + run, {
        brief: 'Limit downloads',
        repoFacts: ['src has the handler'],
        knownDimensions: ['intent', 'constraints', 'dependencies'],
      });
      const args = ' --run ' + run + ' --interview ' + String(start['interviewId']);
      const presentation = {
        prompt: 'Which accounts?',
        options: ['Free', 'All'],
        rationale: 'Free accounts have a quota.',
      };
      const skipped = await ok('interview answer' + args + ' --question q-1', {
        skipped: true,
        presentation,
      });
      expect(skipped['question']).toMatchObject({ dimension: 'acceptance' });
      const ready = await ok('interview answer' + args + ' --question q-2', {
        answer: 'Test only trial accounts',
        clarityUpdates: [
          { dimension: 'scope', clarity: 1 },
          { dimension: 'acceptance', clarity: 1 },
        ],
      });
      expect(ready['status']).toBe('ready');
      const done = await ok('interview finalize' + args, {
        acceptanceCriteria: ['Trial downloads are limited'],
      });
      expect(await readFile(String(done['spec']), 'utf8')).toContain('Which accounts?');
    },
    TIMEOUT,
  );

  it('extracts a JSON object from surrounding prose', () => {
    expect(extractJsonObject('Use {braces} like: ```json\n{"a":{"b":1}}\n```')).toEqual({
      a: { b: 1 },
    });
    expect(extractJsonObject('nothing')).toBeUndefined();
  });

  it(
    'takes one goal from interview to a gated completion',
    async () => {
      const root = await tempRepo();
      const flow = harness(root);
      const { dk, ok } = flow;
      const runId = String((await ok(`run start --session ${SESSION}`))['runId']);
      expect(git(root, 'status', '--porcelain')).toBe('');
      const planId = await approvedPlan(flow, runId, await finishInterview(flow, runId));

      const unknownCheck = await dk(`goal create --plan ${planId}`, {
        ...GOAL,
        checks: { ...CHECKS, tasks: { T9: [['node', 'x']] } },
      });
      expect(unknownCheck.error?.message).toContain('T9');

      const goal = await ok(`goal create --plan ${planId}`, { ...GOAL, checks: CHECKS });
      const worktree = String(goal['worktree']);
      expect(git(worktree, 'branch', '--show-current')).toBe(`dk/${planId}`);
      expect(await readBinding(root, SESSION)).toMatchObject({ status: 'ready', pendingTasks: 2 });

      expect((await dk(`goal start --run ${runId} --task T2`)).error?.code).toBe('blocked');
      await ok(`goal start --run ${runId} --task T1`);

      await writeFile(path.join(worktree, 'src', 'other.txt'), 'x\n');
      const outside = await dk(`goal finish --run ${runId} --task T1 --summary done`);
      expect(outside.error?.message).toContain('src/other.txt');
      await rm(path.join(worktree, 'src', 'other.txt'));

      await writeFile(path.join(worktree, 'src', 'a.txt'), 'BAD\n');
      const failed = await dk(`goal finish --run ${runId} --task T1 --summary done`);
      expect(failed.code).toBe(3);
      expect(failed.out['checkFailed']).toContain('exit code 1');
      await writeFile(path.join(worktree, 'src', 'a.txt'), 'good\n');
      await ok(`goal finish --run ${runId} --task T1 --summary done`);
      expect(await readBinding(root, SESSION)).toMatchObject({
        status: 'executing',
        pendingTasks: 1,
      });

      expect((await dk(`goal close --run ${runId}`)).error?.message).toContain('T2');
      await ok(`goal start --run ${runId} --task T2`);
      await writeFile(path.join(worktree, 'src', 'b.txt'), 'good\n');
      await ok(`goal finish --run ${runId} --task T2 --summary done`);

      const rejecting = harness(
        root,
        new ScriptedEngine({
          ...APPROVALS,
          'review-code': {
            lane: 'code',
            recommendation: 'request-changes',
            findings: [
              {
                id: 'rev-code-1',
                severity: 'high',
                category: 'correctness',
                path: 'src/a.txt',
                line: 1,
                issue: 'wrong text',
                risk: 'readers are misled',
                fix: 'correct it',
              },
            ],
          },
        }),
      );
      const rejected = await rejecting.dk(`goal close --run ${runId}`);
      expect(rejected.code).toBe(3);
      expect(rejected.error?.candidates?.[0]).toContain('wrong text');

      const closed = await ok(`goal close --run ${runId}`);
      expect(closed['status']).toBe('completed');
      const status = await ok(`status ${runId} --json`);
      expect(status['status']).toBe('completed');
      expect(await readBinding(root, SESSION)).toMatchObject({
        status: 'completed',
        pendingTasks: 0,
      });
      expect(existsSync(path.join(root, 'src', 'a.txt'))).toBe(false);
      expect(git(root, 'show', `dk/${planId}:src/b.txt`)).toBe('good');
    },
    TIMEOUT,
  );

  it(
    'keeps a cancelled run stopped and lets a new session take over an interrupted one',
    async () => {
      const root = await tempRepo();
      const flow = harness(root);
      const { dk, ok } = flow;
      const runId = String((await ok(`run start --session ${SESSION}`))['runId']);
      const planId = await approvedPlan(flow, runId, await finishInterview(flow, runId));
      await ok(`goal create --plan ${planId}`, { ...GOAL, checks: CHECKS });
      await ok(`goal start --run ${runId} --task T1`);

      const resumed = await ok(`run resume --run ${runId} --session host-session-2`);
      expect(resumed['next']).toContain('goal finish --task T1');
      expect(await readBinding(root, 'host-session-2')).toMatchObject({
        status: 'executing',
        pendingTasks: 2,
      });

      await ok(`cancel ${runId} --json`);
      expect((await ok(`status ${runId} --json`))['status']).toBe('cancelled');
      expect(await readBinding(root, 'host-session-2')).toMatchObject({
        status: 'cancelled',
        cancelled: true,
        pendingTasks: 0,
      });
      for (const command of [
        `goal finish --run ${runId} --task T1 --summary done`,
        `run resume --run ${runId} --authorize`,
        `team run --run ${runId}`,
      ]) {
        const refused = await dk(command);
        expect(refused.code).toBe(4);
        expect(refused.error?.code).toBe('cancelled');
      }
    },
    TIMEOUT,
  );

  it(
    'integrates parallel workers, retries failed checks and rejects files out of scope',
    async () => {
      const root = await tempRepo();
      const engine = new ScriptedEngine({
        ...APPROVALS,
        T1: [writer('a.txt', 'BAD\n'), writer('a.txt', 'good\n')],
        T2: [writer('stray.txt', 'x\n')],
      });
      const flow = harness(root, engine);
      const { dk, ok } = flow;
      const runId = String((await ok('run start'))['runId']);
      const planId = await approvedPlan(flow, runId, await finishInterview(flow, runId));
      const tasks = [task('T1', 'a.txt'), task('T2', 'b.txt')];
      const goal = await ok(`goal create --plan ${planId}`, { ...GOAL, tasks, checks: CHECKS });

      const partial = await dk(`team run --run ${runId} --workers 2`);
      expect(partial.code).toBe(3);
      expect(partial.out['result']).toBe('failed');
      expect(partial.out['executedTasks']).toEqual(['T1']);
      const worker = engine.specs.find((spec) => spec.taskId === 'T1');
      expect(worker?.autonomy).toBe('low');
      expect(worker?.cwd).not.toBe(goal['worktree']);

      const second = harness(
        root,
        new ScriptedEngine({ ...APPROVALS, T2: writer('b.txt', 'good\n') }),
      );
      const done = await second.ok(`team run --run ${runId}`);
      expect(done['result']).toBe('completed');
      expect(git(root, 'show', `dk/${planId}:src/a.txt`)).toBe('good');
      expect(git(root, 'branch', '--list', 'dk/*').split('\n')).toHaveLength(1);
      expect(git(root, 'worktree', 'list').split('\n')).toHaveLength(2);
    },
    TIMEOUT,
  );

  it(
    'stops running workers when the run is cancelled',
    async () => {
      const root = await tempRepo();
      let started: () => void = () => undefined;
      const running = new Promise<void>((resolve) => (started = resolve));
      const flow = harness(
        root,
        new ScriptedEngine({
          ...APPROVALS,
          T1: async (_spec, signal) => {
            started();
            await new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => {
                resolve();
              });
            });
            return { status: 'done', summary: 'too late' };
          },
        }),
      );
      const { dk, ok } = flow;
      const runId = String((await ok('run start'))['runId']);
      const planId = await approvedPlan(flow, runId, await finishInterview(flow, runId));
      await ok(`goal create --plan ${planId}`, { ...GOAL, checks: CHECKS });
      const team = dk(`team run --run ${runId}`);
      await running;
      await ok(`cancel ${runId} --json`);
      const stopped = await team;
      expect(stopped.code).toBe(4);
      expect((await ok(`status ${runId} --json`))['status']).toBe('cancelled');
    },
    TIMEOUT,
  );

  it(
    'runs autopilot from a finished interview and repairs QA failures only on request',
    async () => {
      const root = await tempRepo();
      const deliberateReview = {
        preMortem: [1, 2, 3].map((n) => ({ scenario: `s${String(n)}`, mitigation: 'm' })),
        architecture: 'fits',
        observability: 'exit codes',
        testMatrix: [{ level: 'unit', check: 'check.mjs' }],
      };
      const engine = new ScriptedEngine({
        ...APPROVALS,
        'autopilot-plan': { plan: PLAN, goal: GOAL },
        'ralplan-architect': [
          {
            verdict: 'reject',
            findings: [{ severity: 'major', message: 'explain rollback' }],
            deliberateReview,
          },
          { verdict: 'approve', deliberateReview },
        ],
        'ralplan-critic': { verdict: 'approve', deliberateReview },
        T1: writer('a.txt', 'good\n'),
        T2: writer('b.txt', 'good\n'),
      });
      const flow = harness(root, engine);
      const runId = String((await flow.ok('run start'))['runId']);
      const interviewId = await finishInterview(flow, runId);
      const result = await flow.ok(
        `autopilot run --run ${runId} --interview ${interviewId}`,
        CHECKS,
      );
      expect(result).toMatchObject({
        status: 'completed',
        phases: ['interview', 'plan', 'execute', 'qa'],
      });
      expect((await flow.ok(`status ${runId} --json`))['status']).toBe('completed');
    },
    TIMEOUT,
  );

  it(
    'runs UltraQA with a bounded repair worker',
    async () => {
      const root = await tempRepo();
      const flow = harness(
        root,
        new ScriptedEngine({
          ...APPROVALS,
          'ultraqa-repair': async (spec) => {
            await writeFile(path.join(spec.cwd, 'src', 'a.txt'), 'good\n');
            return { status: 'repaired', summary: 'fixed' };
          },
        }),
      );
      const { dk, ok } = flow;
      const runId = String((await ok('run start'))['runId']);
      const planId = await approvedPlan(flow, runId, await finishInterview(flow, runId));
      const goal = await ok(`goal create --plan ${planId}`, { ...GOAL, checks: CHECKS });
      const worktree = String(goal['worktree']);
      await writeFile(path.join(worktree, 'src', 'a.txt'), 'BAD\n');
      git(worktree, 'add', '.');
      git(worktree, 'commit', '-q', '-m', 'bad');
      const validators = [{ argv: ['node', 'check.mjs'] }];
      const plain = await dk(`ultraqa run --run ${runId}`, { validators });
      expect(plain.out).toMatchObject({ status: 'failed', reason: 'repair-unavailable' });
      const repaired = await ok(`ultraqa run --run ${runId} --repair`, { validators });
      expect(repaired).toMatchObject({ status: 'passed', cycles: 2 });
    },
    TIMEOUT,
  );

  it('rejects a malformed run id instead of crashing', async () => {
    const result = await harness(await tempRepo()).dk('run resume --run not-a-run/');
    expect(result.code).toBe(2);
  });

  it(
    'reviews a commit range without a run',
    async () => {
      const root = await tempRepo();
      await writeFile(path.join(root, 'src', 'a.txt'), 'new\n');
      git(root, 'add', '.');
      git(root, 'commit', '-q', '-m', 'change');
      const result = await harness(root).ok('code-review run --base HEAD~1');
      expect(result).toMatchObject({ status: 'approved', architecture: 'clear' });
      expect(existsSync(path.join(root, '.dk'))).toBe(false);
    },
    TIMEOUT,
  );
});
