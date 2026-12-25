import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  NodePlanStore,
  NodeRalplanStore,
  createPlan,
  type PlanDraft,
  type RalplanSession,
  type Reviewer,
} from '@droidkit/core';

import { run, type CliIo } from '../src/index.js';

const PARENT = 'parent-cli-session';
const PLAN_ID = 'p-55555555-5555-4555-8555-555555555555';
const RUN_ID = '66666666-6666-4666-8666-666666666666';
const SESSION_ID = '77777777-7777-4777-8777-777777777777';

const roots: string[] = [];
let tick = 0;
const at = (): Date => new Date(Date.UTC(2026, 4, 1, 0, 0, tick++));

const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'dk-cli-card-'));
  roots.push(root);
  return root;
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const planner: Reviewer = { identity: 'planner-cli', sessionId: 'sess-planner-cli' };
const architect: Reviewer = { identity: 'architect-cli', sessionId: 'sess-architect-cli' };
const critic: Reviewer = { identity: 'critic-cli', sessionId: 'sess-critic-cli' };

const draft = (): PlanDraft => ({
  mode: 'review',
  title: 'Review the plan card in the CLI',
  summary: 'Show the plan and review gate without editing source.',
  affectedPaths: [{ path: 'packages/cli/src/plan-card.ts', change: 'Add the read command.' }],
  dependencyOrder: ['plan store', 'ralplan store', 'card renderer'],
  acceptanceCriteria: [
    {
      criterion: 'The CLI blocks a missing approval.',
      verification: 'Run the CLI conformance test',
      kind: 'test',
    },
  ],
  failureAndRollback: 'The command writes no source and can be rerun.',
  risks: [
    { risk: 'The command reports a false approval.', mitigation: 'Authorize the derived card.' },
  ],
  complexity: 'medium',
  nonGoals: ['Do not implement execution.'],
  assumptions: ['The user supplies an explicit project root.'],
});

const expandedReview = {
  preMortem: [
    { scenario: 'A missing review passes.', mitigation: 'Require the approval gate.' },
    { scenario: 'A direct push passes.', mitigation: 'Render push as false.' },
    { scenario: 'An unsafe branch passes.', mitigation: 'Validate the branch policy.' },
  ],
  architecture: 'Keep CLI output derived from validated core state.',
  observability: 'Print receipt hashes and the plan digest.',
  testMatrix: [
    { level: 'unit', check: 'Parse flags and reject unsafe branches.' },
    { level: 'integration', check: 'Run the CLI against real stores.' },
  ],
};

const seedReviewPlan = async (root: string): Promise<void> => {
  const created = createPlan(
    { runId: RUN_ID, projectRoot: root, planId: PLAN_ID, draft: draft() },
    at(),
  );
  await new NodePlanStore(root).save(created.artifact, created.markdown);
};

const approvedSession = async (root: string): Promise<void> => {
  await seedReviewPlan(root);
  let receipt = 0;
  const store = new NodeRalplanStore(root, {
    newSessionId: () => SESSION_ID,
    newReceiptId: () => `rvp-cli-${String(receipt++)}`,
  });
  let session: RalplanSession = await store.start(
    PLAN_ID,
    {
      parentSessionId: PARENT,
      mode: 'deliberate',
      reviewers: { planner, architect, critic },
    },
    at(),
  );
  for (const [role, reviewer] of [
    ['architect', architect],
    ['critic', critic],
  ] as const) {
    const result = await store.recordReview(
      PLAN_ID,
      {
        iteration: session.currentIteration,
        planRevision: session.plan.plan.revision,
        planSha256: session.plan.plan.sha256,
        role,
        verdict: 'approve',
        reviewer,
        findings: [],
        deliberateReview: expandedReview,
      },
      at(),
    );
    session = result.session;
  }
  expect(session.status).toBe('approved');
};

const capture = (): {
  readonly io: CliIo;
  readonly stdout: () => string;
  readonly stderr: () => string;
} => {
  let out = '';
  let err = '';
  return {
    io: { writeOut: (text) => (out += text), writeErr: (text) => (err += text) },
    stdout: () => out,
    stderr: () => err,
  };
};

describe('dk plan card', () => {
  it('prints a blocked card and exits 3 when approval is required but missing', async () => {
    const root = await tempRoot();
    await seedReviewPlan(root);
    const first = capture();
    const code = await run(
      ['plan', 'card', '--project', root, '--plan', PLAN_ID, '--base', 'main', '--json'],
      first.io,
    );
    expect(code).toBe(0);
    const card: unknown = JSON.parse(first.stdout());
    expect(card).toMatchObject({
      review: { state: 'missing', required: true },
      gate: { approved: false, executionAuthorized: false },
    });

    const blocked = capture();
    const blockedCode = await run(
      ['plan', 'card', '--project', root, '--plan', PLAN_ID, '--require-approved'],
      blocked.io,
    );
    expect(blockedCode).toBe(3);
    expect(blocked.stdout()).toBe('');
    expect(blocked.stderr()).toContain('independent review is missing');
  });

  it('prints an approved card and rejects an unsafe execution branch', async () => {
    const root = await tempRoot();
    await approvedSession(root);
    const approved = capture();
    const code = await run(
      [
        'plan',
        'card',
        '--project',
        root,
        '--plan',
        PLAN_ID,
        '--base',
        'main',
        '--require-approved',
        '--json',
      ],
      approved.io,
    );
    expect(code).toBe(0);
    const card = JSON.parse(approved.stdout()) as {
      review: { state: string; receipts: unknown[] };
      gate: { approved: boolean; executionAuthorized: boolean };
      branch: { executionBranch: string; worktreeRequired: boolean; pushAllowed: boolean };
    };
    expect(card.review.state).toBe('approved');
    expect(card.review.receipts).toHaveLength(2);
    expect(card.gate).toMatchObject({ approved: true, executionAuthorized: true });
    expect(card.branch).toMatchObject({
      executionBranch: `omd/${PLAN_ID}`,
      worktreeRequired: true,
      pushAllowed: false,
    });

    const unsafe = capture();
    const unsafeCode = await run(
      [
        'plan',
        'card',
        '--project',
        root,
        '--plan',
        PLAN_ID,
        '--base',
        'main',
        '--branch',
        'main',
        '--require-approved',
      ],
      unsafe.io,
    );
    expect(unsafeCode).toBe(2);
    expect(unsafe.stderr()).toContain('execution branch must differ from the base branch');
  });

  it('rejects malformed arguments and reports help without touching the project', async () => {
    const help = capture();
    await expect(run(['plan', 'card', '--help'], help.io)).resolves.toBe(0);
    expect(help.stdout()).toContain('Usage: omd plan card');

    const missing = capture();
    await expect(run(['plan', 'card', '--plan', PLAN_ID], missing.io)).resolves.toBe(2);
    expect(missing.stderr()).toContain('missing --project');

    const unknown = capture();
    await expect(run(['plan', 'card', '--wat'], unknown.io)).resolves.toBe(2);
    expect(unknown.stderr()).toContain('unknown argument --wat');

    const empty = capture();
    await expect(run([], empty.io)).resolves.toBe(2);
    expect(empty.stderr()).toContain('no command selected');
  });
});
