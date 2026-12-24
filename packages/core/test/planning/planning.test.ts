import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  NodeInterviewStore,
  NodePlanStore,
  PlanError,
  createInterview,
  createPlan,
  finalizeInterview,
  planArtifacts,
  recordInterviewAnswer,
  renderStoredPlan,
  sha256Hex,
  type InterviewSession,
  type PlanArtifact,
  type PlanDraft,
  type SourceInterview,
} from '../../src/index.js';

const PARENT = 'parent-plan-session';
const INTERVIEW_ID = '11111111-1111-4111-8111-111111111111';
const PLAN_ID = 'p-11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';

const roots: string[] = [];
const dates = (): (() => Date) => {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
};

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'omd-plan-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const directDraft = (overrides: Readonly<Record<string, unknown>> = {}): PlanDraft => ({
  mode: 'direct',
  title: 'Add the planning artifact',
  summary: 'Create a durable plan with testable criteria and rollback.',
  affectedPaths: [
    { path: 'packages/core/src/planning', change: 'Add the plan engine and store.' },
    { path: 'packages/core/test/planning', change: 'Exercise the plan contract.' },
  ],
  dependencyOrder: ['plan schema', 'renderer', 'store'],
  acceptanceCriteria: [
    {
      criterion: 'Planning writes no user source file.',
      verification: 'pnpm test packages/core/test/planning',
      kind: 'test',
    },
    {
      criterion: 'The plan digest matches the rendered bytes.',
      verification: 'sha256 is recomputed by the store',
      kind: 'artifact',
    },
  ],
  failureAndRollback: 'If the write fails, restore the prior plan bytes and record the error.',
  risks: [
    {
      risk: 'A plan becomes stale after a source change.',
      mitigation: 'Bind review receipts to the exact plan digest.',
    },
  ],
  complexity: 'medium',
  nonGoals: ['Do not implement a reviewer in this task.'],
  assumptions: ['The parent session owns the plan.'],
  ...overrides,
});

const input = (
  projectRoot: string,
  draft: PlanDraft,
  planId: string = PLAN_ID,
): Readonly<Record<string, unknown>> => ({
  runId: RUN_ID,
  projectRoot,
  planId,
  draft,
});

const create = (
  projectRoot: string,
  draft: PlanDraft = directDraft(),
  planId: string = PLAN_ID,
): { readonly artifact: PlanArtifact; readonly markdown: string } =>
  createPlan(input(projectRoot, draft, planId), new Date('2026-01-01T00:00:00.000Z'));

const expectPlanError = (action: () => unknown, code: string): void => {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(PlanError);
    expect((error as PlanError).code).toBe(code);
    return;
  }
  throw new Error(`expected PlanError ${code}`);
};

const expectPlanErrorAsync = async (
  action: () => Promise<unknown>,
  code: string,
): Promise<void> => {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(PlanError);
    expect((error as PlanError).code).toBe(code);
    return;
  }
  throw new Error(`expected PlanError ${code}`);
};

const completeInterview = async (root: string): Promise<InterviewSession> => {
  const now = dates();
  let session = createInterview(
    {
      parentSessionId: PARENT,
      projectRoot: root,
      profile: 'quick',
      brief: 'Define a plan from the accepted interview spec.',
      repoFacts: ['The project uses strict TypeScript.'],
    },
    now(),
    () => INTERVIEW_ID,
  );
  while (session.status === 'asking') {
    const question = session.questions.find((item) => item.id === session.pendingQuestionId);
    if (question === undefined) throw new Error('missing interview question');
    session = recordInterviewAnswer(
      {
        parentSessionId: PARENT,
        questionId: question.id,
        answer: `Concrete ${question.dimension} answer.`,
        clarityUpdates: [{ dimension: question.dimension, clarity: 0.9 }],
      },
      session,
      now(),
    );
  }
  const finalized = finalizeInterview(
    {
      parentSessionId: PARENT,
      acceptanceCriteria: ['The plan is grounded in the interview spec.'],
      nonGoals: ['Do not execute the plan.'],
      assumptions: ['The spec is accepted.'],
      decisions: [],
    },
    session,
    now(),
  );
  await new NodeInterviewStore(root).saveFinalized(finalized);
  return finalized.session;
};

const sourceOf = (session: InterviewSession): SourceInterview => {
  if (session.spec === undefined) throw new Error('interview spec missing');
  return {
    interviewId: session.interviewId,
    parentSessionId: session.parentSessionId,
    specSha256: session.spec.sha256,
  };
};

describe('planning', () => {
  it('creates a direct draft with a stable hash and complete sections', async () => {
    const root = await tempRoot();
    const { artifact, markdown } = create(root);
    expect(artifact.plan.planId).toBe(PLAN_ID);
    expect(artifact.plan.revision).toBe(0);
    expect(artifact.plan.status).toBe('draft');
    expect(artifact.mode).toBe('direct');
    expect(artifact.reviewRequired).toBe(false);
    expect(artifact.plan.sha256).toBe(sha256Hex(markdown));
    expect(artifact.plan.path).toBe(planArtifacts(root, PLAN_ID).markdownPath);
    expect(markdown).toContain('## Affected paths');
    expect(markdown).toContain('## Dependency order');
    expect(markdown).toContain('## Acceptance criteria');
    expect(markdown).toContain('## Failure and rollback');
    expect(markdown).toContain('## Risks');
    expect(markdown).toContain('Review required: no');
    expect(renderStoredPlan(artifact)).toBe(markdown);
  });

  it('persists a plan, reloads it and leaves user source untouched', async () => {
    const root = await tempRoot();
    const source = path.join(root, 'src', 'app.ts');
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(source, 'export const value = 1;\n');
    const created = create(root);
    const store = new NodePlanStore(root);
    await store.save(created.artifact, created.markdown);
    const loaded = await store.load(PLAN_ID);
    expect(loaded).toEqual(created.artifact);
    expect(await readFile(source, 'utf8')).toBe('export const value = 1;\n');
    expect((await readdir(path.join(root, '.omd', 'plans', PLAN_ID))).sort()).toEqual([
      'plan.json',
      'plan.md',
    ]);

    const artifacts = planArtifacts(root, PLAN_ID);
    await expectPlanErrorAsync(
      () => store.save(created.artifact, `${created.markdown}tampered`),
      'state-invalid',
    );
    await writeFile(artifacts.markdownPath, `${created.markdown}tampered`);
    await expectPlanErrorAsync(() => store.load(PLAN_ID), 'state-invalid');

    await rm(artifacts.markdownPath);
    const outside = await tempRoot();
    await symlink(
      outside,
      artifacts.markdownPath,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await expectPlanErrorAsync(() => store.load(PLAN_ID), 'state-invalid');
    expect(await readdir(outside)).toEqual([]);

    const missingRoot = path.join(root, 'missing-project');
    const orphan = create(missingRoot);
    await expectPlanErrorAsync(
      () => new NodePlanStore(missingRoot).save(orphan.artifact, orphan.markdown),
      'state-invalid',
    );
    await expect(access(missingRoot)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('binds an interview plan to the exact complete interview spec', async () => {
    const root = await tempRoot();
    const interview = await completeInterview(root);
    const draft = directDraft({
      mode: 'interview',
      sourceInterview: sourceOf(interview),
    });
    const created = create(root, draft);
    expect(created.artifact.sourceInterview?.specSha256).toBe(interview.spec?.sha256);
    expect(created.markdown).toContain('Source interview:');
    await new NodePlanStore(root).save(created.artifact, created.markdown);

    const wrong = create(
      root,
      directDraft({
        mode: 'interview',
        sourceInterview: { ...sourceOf(interview), specSha256: 'f'.repeat(64) },
      }),
      'p-11111111-1111-4111-8111-111111111112',
    );
    await expectPlanErrorAsync(
      () => new NodePlanStore(root).save(wrong.artifact, wrong.markdown),
      'source-invalid',
    );

    const specPath = interview.spec?.path;
    if (specPath === undefined) throw new Error('interview spec path missing');
    await writeFile(specPath, 'tampered spec');
    const afterTamper = create(
      root,
      directDraft({
        mode: 'interview',
        sourceInterview: sourceOf(interview),
      }),
      'p-11111111-1111-4111-8111-111111111113',
    );
    await expectPlanErrorAsync(
      () => new NodePlanStore(root).save(afterTamper.artifact, afterTamper.markdown),
      'source-invalid',
    );
  });

  it('invalidates a reloaded plan when its source interview spec changes', async () => {
    const root = await tempRoot();
    const interview = await completeInterview(root);
    const created = create(
      root,
      directDraft({ mode: 'interview', sourceInterview: sourceOf(interview) }),
    );
    const store = new NodePlanStore(root);
    await store.save(created.artifact, created.markdown);
    expect(await store.load(PLAN_ID)).toEqual(created.artifact);

    if (interview.spec === undefined) throw new Error('interview spec missing');
    await writeFile(interview.spec.path, 'tampered spec');
    await expectPlanErrorAsync(() => store.load(PLAN_ID), 'source-invalid');
  });

  it('marks review plans as requiring independent review and still makes no edits', async () => {
    const root = await tempRoot();
    const interview = await completeInterview(root);
    const bound = create(
      root,
      directDraft({ mode: 'review', sourceInterview: sourceOf(interview) }),
      'p-11111111-1111-4111-8111-111111111114',
    );
    expect(bound.artifact.reviewRequired).toBe(true);
    expect(bound.markdown).toContain('Source interview:');
    expect(bound.markdown).toContain('Review required: yes');
    expect(bound.artifact.plan.status).toBe('draft');
    expect(bound.markdown).not.toContain('Implementation started');

    const unsourced = create(
      root,
      directDraft({ mode: 'review' }),
      'p-11111111-1111-4111-8111-111111111115',
    );
    expect(unsourced.artifact.reviewRequired).toBe(true);
    expect(unsourced.artifact.sourceInterview).toBeUndefined();
    await new NodePlanStore(root).save(unsourced.artifact, unsourced.markdown);
    expect(await new NodePlanStore(root).load(unsourced.artifact.plan.planId)).toEqual(
      unsourced.artifact,
    );

    expectPlanError(
      () =>
        create(
          root,
          directDraft({ sourceInterview: sourceOf(interview) }),
          'p-11111111-1111-4111-8111-111111111116',
        ),
      'invalid-input',
    );
  });

  it('rejects invalid criteria, paths, dependencies, risks and modes', async () => {
    const root = await tempRoot();
    const base = directDraft();
    const firstCriterion = base.acceptanceCriteria[0];
    if (firstCriterion === undefined) throw new Error('fixture criterion missing');
    const cases: readonly Readonly<Record<string, unknown>>[] = [
      { acceptanceCriteria: [] },
      {
        acceptanceCriteria: [{ criterion: 'Same text.', verification: 'Same text.', kind: 'test' }],
      },
      {
        acceptanceCriteria: [...base.acceptanceCriteria, { ...firstCriterion }],
      },
      {
        acceptanceCriteria: [
          ...base.acceptanceCriteria,
          { ...firstCriterion, criterion: ` ${firstCriterion.criterion} ` },
        ],
      },
      { affectedPaths: [{ path: '/absolute/path', change: 'bad' }] },
      {
        affectedPaths: [
          { path: 'src/a', change: 'one' },
          { path: 'src/a', change: 'two' },
        ],
      },
      {
        affectedPaths: [
          { path: 'src/a', change: 'one' },
          { path: 'src\\a', change: 'two' },
        ],
      },
      { dependencyOrder: [] },
      { dependencyOrder: ['same', 'same'] },
      { dependencyOrder: ['same', ' same '] },
      { risks: [] },
      { risks: [{ risk: 'missing mitigation' }] },
      { failureAndRollback: '' },
      { title: 'line one\nline two' },
      { mode: 'interview' },
    ];
    for (const override of cases) {
      expectPlanError(() => create(root, directDraft(override)), 'invalid-input');
    }
    expectPlanError(
      () =>
        createPlan({ ...input(root, base), planId: '../escape' }, new Date('2026-01-01T00:00:00Z')),
      'invalid-input',
    );
    expectPlanError(() => createPlan(input(root, base), new Date(Number.NaN)), 'invalid-input');
  });

  it('rejects a source interview that is missing or redirected outside the project', async () => {
    const root = await tempRoot();
    const missing = create(
      root,
      directDraft({
        mode: 'interview',
        sourceInterview: {
          interviewId: '33333333-3333-4333-8333-333333333333',
          parentSessionId: PARENT,
          specSha256: 'e'.repeat(64),
        },
      }),
    );
    await expectPlanErrorAsync(
      () => new NodePlanStore(root).save(missing.artifact, missing.markdown),
      'source-invalid',
    );

    const outside = await tempRoot();
    await symlink(
      outside,
      path.join(root, '.omd'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    await expectPlanErrorAsync(
      () => new NodePlanStore(root).save(missing.artifact, missing.markdown),
      'source-invalid',
    );
    expect(await readdir(outside)).toEqual([]);
  });

  it('rejects a junction that redirects the plan directory outside the project', async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await symlink(
      outside,
      path.join(root, '.omd'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const created = create(root);
    await expectPlanErrorAsync(
      () => new NodePlanStore(root).save(created.artifact, created.markdown),
      'state-invalid',
    );
    expect(await readdir(outside)).toEqual([]);
  });
});
