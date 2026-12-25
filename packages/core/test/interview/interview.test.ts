import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  INTERVIEW_PROFILES,
  InterviewError,
  NodeInterviewStore,
  createInterview,
  finalizeInterview,
  interviewArtifacts,
  parseInterviewSession,
  pauseInterview,
  recordInterviewAnswer,
  resolveInterviewCap,
  resumeInterview,
  revisitInterviewQuestion,
  scoreClarity,
  type InterviewQuestion,
  type InterviewSession,
} from '../../src/index.js';

const INTERVIEW_ID = '11111111-1111-4111-8111-111111111111';
const PARENT = 'parent-session-1';

const roots: string[] = [];

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'dk-interview-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const create = (
  projectRoot: string,
  overrides: Readonly<Record<string, unknown>> = {},
): InterviewSession =>
  createInterview(
    {
      parentSessionId: PARENT,
      projectRoot,
      profile: 'standard',
      brief: 'Make the workflow clearer without changing user source.',
      repoFacts: ['The repository uses strict TypeScript and pnpm.'],
      ...overrides,
    },
    new Date('2026-01-01T00:00:00.000Z'),
    () => INTERVIEW_ID,
  );

const pending = (session: InterviewSession): InterviewQuestion => {
  const id = session.pendingQuestionId;
  if (id === undefined) throw new Error('expected a pending question');
  const question = session.questions.find((candidate) => candidate.id === id);
  if (question === undefined) throw new Error('pending question is missing');
  return question;
};

const answer = (
  session: InterviewSession,
  clarity: number,
  now: Date = new Date('2026-01-01T00:00:01.000Z'),
): InterviewSession => {
  const question = pending(session);
  return recordInterviewAnswer(
    {
      parentSessionId: session.parentSessionId,
      questionId: question.id,
      answer: `Answer for ${question.dimension}.`,
      clarityUpdates: [{ dimension: question.dimension, clarity }],
    },
    session,
    now,
  );
};

const untilReady = (session: InterviewSession, clarity = 0.9): InterviewSession => {
  let current = session;
  for (let round = 0; round < session.maxRounds && current.status === 'asking'; round += 1) {
    current = answer(current, clarity);
  }
  return current;
};

const finalize = (session: InterviewSession) =>
  finalizeInterview(
    {
      parentSessionId: session.parentSessionId,
      acceptanceCriteria: ['The targeted checks pass.', 'No user source file is changed.'],
      nonGoals: ['Do not publish or push.'],
      assumptions: ['The repository facts are current.'],
      decisions: [{ decision: 'scope confirmed', rationale: 'The user named the target paths.' }],
    },
    session,
    new Date('2026-01-01T00:01:00.000Z'),
  );

const expectInterviewError = (action: () => unknown, code: string): void => {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(InterviewError);
    expect((error as InterviewError).code).toBe(code);
    return;
  }
  throw new Error(`expected InterviewError ${code}`);
};

const expectInterviewErrorAsync = async (
  action: () => Promise<unknown>,
  code: string,
): Promise<void> => {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(InterviewError);
    expect((error as InterviewError).code).toBe(code);
    return;
  }
  throw new Error(`expected InterviewError ${code}`);
};

describe('grill me', () => {
  it('skips settled dimensions and records the real options and write-in', async () => {
    const start = create(await tempRoot(), {
      knownDimensions: ['intent', 'constraints', 'dependencies'],
    });
    expect(pending(start).dimension).toBe('scope');
    const ready = recordInterviewAnswer(
      {
        parentSessionId: PARENT,
        questionId: pending(start).id,
        presentation: {
          prompt: 'Which clients?',
          options: ['Web', 'Mobile'],
          rationale: 'Web already has tests.',
        },
        answer: 'Both, with a smoke test for each.',
        clarityUpdates: [
          { dimension: 'scope', clarity: 0.9 },
          { dimension: 'acceptance', clarity: 1 },
        ],
      },
      start,
      new Date('2026-01-01T00:00:01Z'),
    );
    expect(ready.status).toBe('ready');
    expect(ready.rounds).toBe(1);
    const { markdown } = finalize(ready);
    expect(markdown).toContain('Which clients?');
    expect(markdown).toContain('1. Web (Recommended)');
    expect(markdown).toContain('2. Mobile');
    expect(markdown).toContain('Both, with a smoke test for each.');
  });

  it('does not fabricate answers for a fully specified brief', async () => {
    const session = create(await tempRoot(), {
      knownDimensions: ['intent', 'scope', 'constraints', 'acceptance', 'dependencies'],
    });
    expect(session.questions).toEqual([]);
    expect(finalize(session).session.rounds).toBe(0);
  });

  it('defers skipped decisions without accepting them even below the threshold', async () => {
    let current = create(await tempRoot(), {
      profile: 'quick',
      knownDimensions: ['intent', 'scope', 'constraints'],
    });
    const skip = () =>
      recordInterviewAnswer(
        { parentSessionId: PARENT, questionId: pending(current).id, skipped: true },
        current,
        new Date('2026-01-01T00:00:01Z'),
      );
    current = skip();
    expect(pending(current).dimension).toBe('dependencies');
    current = answer(current, 1);
    expect(current.ambiguity).toBeLessThan(current.scoring.threshold);
    expect(pending(current).dimension).toBe('acceptance');
    for (let i = 0; i < 3; i++) current = skip();
    expect(current.status).toBe('blocked');
    expectInterviewError(() => finalize(current), 'not-ready');
    const accepted = resolveInterviewCap(
      {
        parentSessionId: PARENT,
        decision: 'accept-assumptions',
        assumptions: ['Use existing tests.'],
      },
      current,
      new Date('2026-01-01T00:00:02Z'),
    );
    expect(finalize(accepted).markdown).toContain('Skipped without a decision.');
  });

  it('records the profile limits, weights and score version', async () => {
    const root = await tempRoot();
    for (const profile of ['quick', 'standard', 'deep'] as const) {
      const session = create(root, { profile });
      expect(session.maxRounds).toBe(INTERVIEW_PROFILES[profile].maxRounds);
      expect(session.scoring.threshold).toBe(INTERVIEW_PROFILES[profile].threshold);
      expect(session.scoring.version).toBe('dk-ambiguity-v1');
      expect(session.scoring.weights).toEqual({
        intent: 0.28,
        scope: 0.22,
        constraints: 0.18,
        acceptance: 0.2,
        dependencies: 0.12,
      });
      expect(session.ambiguity).toBe(1);
      expect(pending(session).dimension).toBe('intent');
      expect(session.questions).toHaveLength(1);
      expect(session.status).toBe('asking');
    }
  });

  it('asks one parent question at a time and becomes ready at the threshold', async () => {
    const root = await tempRoot();
    let session = create(root);
    for (let round = 0; round < 5; round += 1) {
      expect(session.questions.filter((question) => question.answer === undefined)).toHaveLength(1);
      session = answer(session, 0.9);
    }
    expect(session.rounds).toBe(5);
    expect(session.ambiguity).toBeCloseTo(0.1, 6);
    expect(scoreClarity(session.scoring, session.clarity)).toBe(session.ambiguity);
    expect(session.status).toBe('ready');
    expect(session.pendingQuestionId).toBeUndefined();
    expect(session.questions.every((question) => question.answer !== undefined)).toBe(true);
  });

  it('covers every clarity dimension before accepting a below-threshold score', async () => {
    const root = await tempRoot();
    let session = create(root, { profile: 'quick' });
    for (let round = 0; round < 4; round += 1) {
      session = answer(session, 0.95);
    }
    expect(session.ambiguity).toBeLessThan(session.scoring.threshold);
    expect(session.status).toBe('asking');
    expect(pending(session).dimension).toBe('dependencies');
    session = answer(session, 0.95);
    expect(session.status).toBe('ready');
    expect(
      session.questions.filter((question) => question.dimension === 'dependencies'),
    ).toHaveLength(1);
  });

  it('blocks at the profile cap and requires a narrow or accepted-assumption decision', async () => {
    const root = await tempRoot();
    let session = create(root, { profile: 'quick' });
    session = untilReady(session, 0);
    expect(session.rounds).toBe(5);
    expect(session.ambiguity).toBe(1);
    expect(session.status).toBe('blocked');
    expect(session.blocker?.code).toBe('ambiguity-cap');
    expectInterviewError(() => finalize(session), 'not-ready');

    const narrowed = resolveInterviewCap(
      { parentSessionId: PARENT, decision: 'narrow' },
      session,
      new Date('2026-01-01T00:00:30.000Z'),
    );
    expect(narrowed.status).toBe('blocked');
    expect(narrowed.blocker?.code).toBe('ambiguity-narrowed');
    expectInterviewError(
      () =>
        resolveInterviewCap(
          {
            parentSessionId: PARENT,
            decision: 'accept-assumptions',
            assumptions: ['Assume the narrower scope.'],
          },
          narrowed,
          new Date('2026-01-01T00:00:31.000Z'),
        ),
      'invalid-transition',
    );

    const accepted = resolveInterviewCap(
      {
        parentSessionId: PARENT,
        decision: 'accept-assumptions',
        assumptions: ['Keep the implementation inside the DroidKit state directory.'],
      },
      session,
      new Date('2026-01-01T00:00:32.000Z'),
    );
    expect(accepted.status).toBe('ready');
    expect(accepted.ambiguity).toBe(1);
    expect(accepted.acceptedAssumptions).toEqual([
      'Keep the implementation inside the DroidKit state directory.',
    ]);
    const finalized = finalize(accepted);
    expect(finalized.session.status).toBe('complete');
    expect(finalized.markdown).toContain('## Cap decision');
    expect(finalized.markdown).toContain(
      'Keep the implementation inside the DroidKit state directory.',
    );
  });

  it('pauses and resumes without losing questions, and round-trips through the store', async () => {
    const root = await tempRoot();
    let session = create(root);
    session = answer(session, 0.6);
    const store = new NodeInterviewStore(root);
    await store.save(session);
    const loaded = await store.load(INTERVIEW_ID, PARENT);
    expect(loaded).toEqual(session);

    const paused = pauseInterview(
      { parentSessionId: PARENT },
      session,
      new Date('2026-01-01T00:00:40.000Z'),
    );
    await store.save(paused);
    const loadedPaused = await store.load(INTERVIEW_ID, PARENT);
    expect(loadedPaused.paused).toBe(true);
    expect(loadedPaused.pendingQuestionId).toBe(paused.pendingQuestionId);
    expectInterviewError(
      () => answer(loadedPaused, 0.8, new Date('2026-01-01T00:00:41.000Z')),
      'invalid-transition',
    );
    const resumed = resumeInterview(
      { parentSessionId: PARENT },
      loadedPaused,
      new Date('2026-01-01T00:00:42.000Z'),
    );
    const next = answer(resumed, 0.8, new Date('2026-01-01T00:00:43.000Z'));
    expect(next.paused).toBe(false);
    expect(next.rounds).toBe(2);
    await expectInterviewErrorAsync(
      () => store.load(INTERVIEW_ID, 'another-parent'),
      'parent-mismatch',
    );
  });

  it('revisits one earlier assumption and rejects a second revisit', async () => {
    const root = await tempRoot();
    let session = create(root);
    session = answer(session, 0.4);
    const first = session.questions[0];
    if (first === undefined) throw new Error('first question missing');
    const revisited = revisitInterviewQuestion(
      { parentSessionId: PARENT, questionId: first.id },
      session,
      new Date('2026-01-01T00:00:50.000Z'),
    );
    const revisitQuestion = pending(revisited);
    expect(revisited.revisitUsed).toBe(true);
    expect(revisitQuestion.revisitOf).toBe(first.id);
    expect(revisitQuestion.dimension).toBe(first.dimension);
    expect(revisited.questions.filter((question) => question.answer === undefined)).toHaveLength(1);
    const lowered = recordInterviewAnswer(
      {
        parentSessionId: PARENT,
        questionId: revisitQuestion.id,
        answer: 'The earlier assumption was too optimistic.',
        clarityUpdates: [{ dimension: first.dimension, clarity: 0.2 }],
      },
      revisited,
      new Date('2026-01-01T00:00:51.000Z'),
    );
    expect(lowered.clarity[first.dimension]).toBe(0.2);
    expectInterviewError(
      () =>
        revisitInterviewQuestion(
          { parentSessionId: PARENT, questionId: first.id },
          lowered,
          new Date('2026-01-01T00:00:52.000Z'),
        ),
      'invalid-transition',
    );
  });

  it('writes a spec with criteria, non-goals, decision log and no source edits', async () => {
    const root = await tempRoot();
    const source = path.join(root, 'src', 'app.ts');
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(source, 'export const value = 1;\n');
    const store = new NodeInterviewStore(root);
    const session = untilReady(create(root));
    expect(session.status).toBe('ready');
    const finalized = finalize(session);
    await expectInterviewErrorAsync(() => store.save(finalized.session), 'state-invalid');
    await store.saveFinalized(finalized);

    const loaded = await store.load(INTERVIEW_ID, PARENT);
    expect(loaded.status).toBe('complete');
    expect(loaded.spec?.sha256).toBe(finalized.session.spec?.sha256);
    const spec = await readFile(
      path.join(root, '.dk', 'interviews', INTERVIEW_ID, 'spec.md'),
      'utf8',
    );
    expect(spec).toContain('# Grill Me Specification');
    expect(spec).toContain('## Acceptance criteria');
    expect(spec).toContain('## Non-goals');
    expect(spec).toContain('## Decision log');
    expect(spec).toContain('The targeted checks pass.');
    expect(spec).toContain('Do not publish or push.');
    expect(spec).toContain('dk-ambiguity-v1');
    expect(await readFile(source, 'utf8')).toBe('export const value = 1;\n');
    const interviewFiles = await readdir(path.join(root, '.dk', 'interviews', INTERVIEW_ID));
    expect(interviewFiles.sort()).toEqual(['session.json', 'spec.md']);
  });

  it('records an autoresearch evaluator and artifact contract in the spec', async () => {
    const root = await tempRoot();
    const session = create(root, {
      autoresearch: {
        evaluator: 'pnpm test --filter interview',
        researchArtifact: 'docs/research/interview.md',
      },
    });
    const finalized = finalize(untilReady(session));
    expect(finalized.markdown).toContain('## Autoresearch contract');
    expect(finalized.markdown).toContain('pnpm test --filter interview');
    expect(finalized.markdown).toContain('docs/research/interview.md');
  });

  it('rejects invalid boundaries, decreasing clarity and tampered persisted state', async () => {
    const root = await tempRoot();
    expectInterviewError(() => create(root, { repoFacts: [] }), 'invalid-input');
    expectInterviewError(() => createInterview({}, new Date(Number.NaN)), 'invalid-input');
    const session = create(root);
    const question = pending(session);
    expectInterviewError(
      () =>
        recordInterviewAnswer(
          {
            parentSessionId: 'other',
            questionId: question.id,
            answer: 'No.',
            clarityUpdates: [{ dimension: 'intent', clarity: 0.5 }],
          },
          session,
          new Date('2026-01-01T00:00:02.000Z'),
        ),
      'parent-mismatch',
    );
    expectInterviewError(
      () =>
        recordInterviewAnswer(
          {
            parentSessionId: PARENT,
            questionId: 'q-2',
            answer: 'Wrong question.',
            clarityUpdates: [{ dimension: 'intent', clarity: 0.5 }],
          },
          session,
          new Date('2026-01-01T00:00:03.000Z'),
        ),
      'invalid-transition',
    );
    const answered = answer(session, 0.5, new Date('2026-01-01T00:00:04.000Z'));
    const next = pending(answered);
    expectInterviewError(
      () =>
        recordInterviewAnswer(
          {
            parentSessionId: PARENT,
            questionId: next.id,
            answer: 'Decrease.',
            clarityUpdates: [{ dimension: 'intent', clarity: 0.4 }],
          },
          answered,
          new Date('2026-01-01T00:00:05.000Z'),
        ),
      'invalid-transition',
    );

    const store = new NodeInterviewStore(root);
    await store.save(answered);
    const artifacts = interviewArtifacts(root, INTERVIEW_ID);
    const tampered = { ...answered, ambiguity: 0.01 };
    await writeFile(artifacts.sessionPath, JSON.stringify(tampered));
    await expectInterviewErrorAsync(() => store.load(INTERVIEW_ID, PARENT), 'state-invalid');
  });

  it('rejects a junction that redirects the state directory outside the project', async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await symlink(
      outside,
      path.join(root, '.dk'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const store = new NodeInterviewStore(root);
    await expectInterviewErrorAsync(() => store.save(create(root)), 'state-invalid');
    expect(await readdir(outside)).toEqual([]);
  });

  it('rejects state paths outside the project root', async () => {
    const root = await tempRoot();
    expectInterviewError(() => new NodeInterviewStore('relative/root'), 'invalid-input');
    expectInterviewError(() => interviewArtifacts(root, '../escape'), 'invalid-input');
    expectInterviewError(() => parseInterviewSession({ schemaVersion: 1 }), 'state-invalid');
  });
});
