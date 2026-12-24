import { describe, expect, it } from 'vitest';

import {
  CodeReview,
  PortError,
  ReviewError,
  reviewResultSchema,
  type GitDiff,
  type ReviewLaneInput,
  type ReviewLanePort,
  type ReviewSourcePort,
} from '../../src/index.js';
import { ManualClock } from '../../src/testing/index.js';

const BASE = 'a'.repeat(40);
const RESULT = 'b'.repeat(40);
const DIFF = 'c'.repeat(64);
const OTHER_DIFF = 'd'.repeat(64);
const AT = '2024-05-01T10:00:00.000Z';
const FILES = ['src/a.ts', 'src/b.ts'] as const;
const AUTHOR = { identity: 'author-1', sessionId: 'sess-author' };
const CODE = { identity: 'code-reviewer-1', sessionId: 'sess-code' };
const ARCHITECT = { identity: 'architect-1', sessionId: 'sess-arch' };

const source = (overrides: Partial<GitDiff> = {}): GitDiff => ({
  base: BASE,
  result: RESULT,
  sha256: DIFF,
  filesChanged: 2,
  files: [...FILES],
  ...overrides,
});

const finding = (id: string, overrides: Record<string, unknown> = {}) => ({
  id: `rev-${id}`,
  severity: 'medium',
  category: 'correctness',
  path: 'src/a.ts',
  line: 1,
  issue: 'The branch is wrong.',
  risk: 'The user sees stale state.',
  fix: 'Use the current revision.',
  ...overrides,
});

const codeReport = (findings: unknown[] = [], recommendation = 'approve') => ({
  lane: 'code',
  reviewer: CODE,
  diffSha256: DIFF,
  recommendation,
  findings,
});

const architectureReport = (findings: unknown[] = [], status = 'clear') => ({
  lane: 'architecture',
  reviewer: ARCHITECT,
  diffSha256: DIFF,
  status,
  findings,
});

class FakeSource implements ReviewSourcePort {
  readonly calls: { base: string; result: string }[] = [];
  error: Error | undefined;

  constructor(private readonly snapshots: GitDiff[]) {}

  snapshot(request: { base: string; result: string }, signal: AbortSignal): Promise<GitDiff> {
    this.calls.push(request);
    if (signal.aborted) return Promise.reject(new PortError('aborted', 'cancelled'));
    if (this.error !== undefined) return Promise.reject(this.error);
    const snapshot = this.snapshots[Math.min(this.calls.length - 1, this.snapshots.length - 1)];
    return snapshot === undefined
      ? Promise.reject(new Error('missing snapshot'))
      : Promise.resolve(snapshot);
  }
}

class FakeLane implements ReviewLanePort {
  readonly calls: ReviewLaneInput[] = [];

  constructor(private readonly handler: (input: ReviewLaneInput) => unknown) {}

  review(input: ReviewLaneInput): Promise<unknown> {
    this.calls.push(input);
    return Promise.resolve().then(() => this.handler(input));
  }
}

const request = (pullRequest?: Record<string, unknown>) => ({
  schemaVersion: 1,
  source: { base: BASE, result: RESULT },
  author: AUTHOR,
  ...(pullRequest === undefined ? {} : { pullRequest }),
});

const review = (
  code: unknown,
  architecture: unknown,
  options: { readonly source?: FakeSource } = {},
): CodeReview =>
  new CodeReview({
    source: options.source ?? new FakeSource([source()]),
    codeReviewer: new FakeLane(() => code),
    architect: new FakeLane(() => architecture),
    clock: new ManualClock(AT),
  });

describe('CodeReview', () => {
  it('approves only when both independent lanes are clean and bound to the exact diff', async () => {
    const sourcePort = new FakeSource([source(), source()]);
    const qa = review(codeReport(), architectureReport(), { source: sourcePort });

    const result = await qa.review(request());

    expect(result).toMatchObject({
      status: 'approved',
      recommendation: 'approve',
      source: { base: BASE, result: RESULT, sha256: DIFF },
      counts: { critical: 0, high: 0, medium: 0, low: 0 },
      findings: [],
    });
    expect(result.code.reviewer).toEqual(CODE);
    expect(result.architecture.reviewer).toEqual(ARCHITECT);
    expect(result.author).toEqual(AUTHOR);
    expect(sourcePort.calls).toEqual([
      { base: BASE, result: RESULT },
      { base: BASE, result: RESULT },
    ]);
  });

  it('isolates lane inputs so a lane cannot rewrite the reviewed source or author', async () => {
    const code = new FakeLane((input) => {
      input.source.files[0] = 'src/outside.ts';
      input.author.identity = 'rewritten-author';
      return codeReport();
    });
    const architect = new FakeLane(() => architectureReport());
    const qa = new CodeReview({
      source: new FakeSource([source(), source()]),
      codeReviewer: code,
      architect,
      clock: new ManualClock(AT),
    });

    const result = await qa.review(request());

    expect(result.source.files).toEqual([...FILES]);
    expect(result.author).toEqual(AUTHOR);
    expect(architect.calls[0]?.source.files).toEqual([...FILES]);
    expect(code.calls[0]?.source).not.toBe(architect.calls[0]?.source);
    expect(code.calls[0]?.signal).toBe(architect.calls[0]?.signal);
  });

  it('requests changes when the code lane reports a high finding', async () => {
    const result = await review(
      codeReport([finding('a', { severity: 'high' })], 'request-changes'),
      architectureReport(),
    ).review(request());

    expect(result).toMatchObject({
      status: 'changes-requested',
      recommendation: 'request-changes',
      counts: { critical: 0, high: 1, medium: 0, low: 0 },
    });
    expect(result.findings[0]).toMatchObject({
      id: 'rev-a',
      lane: 'code',
      path: 'src/a.ts',
      line: 1,
    });
  });

  it('lets an architecture block override a clean code lane', async () => {
    const result = await review(
      codeReport(),
      architectureReport([finding('b', { category: 'architecture' })], 'block'),
    ).review(request());

    expect(result).toMatchObject({
      status: 'changes-requested',
      recommendation: 'request-changes',
    });
    expect(result.findings[0]).toMatchObject({ lane: 'architecture', category: 'architecture' });
  });

  it('downgrades a clean code lane to comment when architecture has a watch item', async () => {
    const result = await review(
      codeReport(),
      architectureReport([finding('c', { severity: 'low' })], 'watch'),
    ).review(request());

    expect(result).toMatchObject({ status: 'commented', recommendation: 'comment' });
  });

  it('rejects a critical architecture finding that does not block', async () => {
    await expect(
      review(
        codeReport(),
        architectureReport([finding('arch-critical', { severity: 'critical' })], 'watch'),
      ).review(request()),
    ).rejects.toMatchObject({ code: 'invalid-lane' });
  });

  it('keeps a code comment non-approving even when architecture is clear', async () => {
    const result = await review(codeReport([finding('d')], 'comment'), architectureReport()).review(
      request(),
    );

    expect(result).toMatchObject({ status: 'commented', recommendation: 'comment' });
  });

  it('rejects an approving lane with a critical finding', async () => {
    await expect(
      review(
        codeReport([finding('e', { severity: 'critical' })], 'approve'),
        architectureReport(),
      ).review(request()),
    ).rejects.toMatchObject({ code: 'invalid-lane' });
  });

  it('rejects a changes-requested lane with no findings', async () => {
    await expect(
      review(codeReport([], 'request-changes'), architectureReport()).review(request()),
    ).rejects.toMatchObject({ code: 'invalid-lane' });
  });

  it('rejects an unbound lane report', async () => {
    await expect(
      review({ ...codeReport(), diffSha256: OTHER_DIFF }, architectureReport()).review(request()),
    ).rejects.toMatchObject({ code: 'invalid-lane' });
  });

  it('rejects a finding outside the reviewed files', async () => {
    await expect(
      review(
        codeReport([finding('f', { path: 'src/outside.ts' })], 'comment'),
        architectureReport(),
      ).review(request()),
    ).rejects.toMatchObject({ code: 'invalid-lane' });
  });

  it('rejects duplicate finding ids across lanes', async () => {
    await expect(
      review(
        codeReport([finding('shared')], 'comment'),
        architectureReport([finding('shared', { path: 'src/b.ts' })], 'watch'),
      ).review(request()),
    ).rejects.toMatchObject({ code: 'invalid-lane' });
  });

  it('does not approve when a lane is missing or malformed', async () => {
    await expect(
      review(codeReport(), { lane: 'architecture', status: 'clear' }).review(request()),
    ).rejects.toMatchObject({ code: 'invalid-lane' });
  });

  it('does not leak a lane exception and blocks approval', async () => {
    const failing = new FakeLane(() => {
      throw new Error('secret lane failure');
    });
    const qa = new CodeReview({
      source: new FakeSource([source()]),
      codeReviewer: failing,
      architect: new FakeLane(() => architectureReport()),
      clock: new ManualClock(AT),
    });

    const error = await qa.review(request()).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ReviewError);
    expect(error).toMatchObject({ code: 'independent-review-unavailable' });
    expect((error as Error).message).not.toContain('secret');
  });

  it('rejects a reviewer that is the author or the other lane', async () => {
    await expect(
      review({ ...codeReport(), reviewer: AUTHOR }, architectureReport()).review(request()),
    ).rejects.toMatchObject({ code: 'independent-review-unavailable' });

    await expect(
      review({ ...codeReport(), reviewer: ARCHITECT }, architectureReport()).review(request()),
    ).rejects.toMatchObject({ code: 'independent-review-unavailable' });

    await expect(
      review(codeReport(), { ...architectureReport(), reviewer: AUTHOR }).review(request()),
    ).rejects.toMatchObject({ code: 'independent-review-unavailable' });

    await expect(
      review(
        { ...codeReport(), reviewer: { identity: 'code-2', sessionId: 'sess-author' } },
        architectureReport(),
      ).review(request()),
    ).rejects.toMatchObject({ code: 'independent-review-unavailable' });

    await expect(
      review(codeReport(), {
        ...architectureReport(),
        reviewer: { identity: 'arch-2', sessionId: 'sess-author' },
      }).review(request()),
    ).rejects.toMatchObject({ code: 'independent-review-unavailable' });

    await expect(
      review(
        { ...codeReport(), reviewer: { identity: 'code-2', sessionId: 'sess-shared' } },
        { ...architectureReport(), reviewer: { identity: 'arch-2', sessionId: 'sess-shared' } },
      ).review(request()),
    ).rejects.toMatchObject({ code: 'independent-review-unavailable' });
  });

  it('invalidates the review when the diff changes between snapshots', async () => {
    const sourcePort = new FakeSource([
      source(),
      source({ sha256: OTHER_DIFF, filesChanged: 1, files: ['src/a.ts'] }),
    ]);

    await expect(
      review(codeReport(), architectureReport(), { source: sourcePort }).review(request()),
    ).rejects.toMatchObject({ code: 'source-changed' });
    expect(sourcePort.calls).toHaveLength(2);
  });

  it('detects a changed file list even when the digest and count are unchanged', async () => {
    const sourcePort = new FakeSource([source(), source({ files: ['src/b.ts', 'src/a.ts'] })]);

    await expect(
      review(codeReport(), architectureReport(), { source: sourcePort }).review(request()),
    ).rejects.toMatchObject({ code: 'source-changed' });
  });

  it('rejects a source that does not match the requested range', async () => {
    const sourcePort = new FakeSource([source({ result: 'd'.repeat(40) })]);

    await expect(
      review(codeReport(), architectureReport(), { source: sourcePort }).review(request()),
    ).rejects.toMatchObject({ code: 'source-unavailable' });
  });

  it('rejects a source aborted port failure', async () => {
    const sourcePort = new FakeSource([source()]);
    sourcePort.error = new PortError('aborted', 'cancelled');

    await expect(
      review(codeReport(), architectureReport(), { source: sourcePort }).review(request()),
    ).rejects.toMatchObject({ code: 'aborted' });
  });

  it('rejects a lane aborted port failure', async () => {
    const qa = new CodeReview({
      source: new FakeSource([source()]),
      codeReviewer: new FakeLane(() => Promise.reject(new PortError('aborted', 'cancelled'))),
      architect: new FakeLane(() => architectureReport()),
      clock: new ManualClock(AT),
    });

    await expect(qa.review(request())).rejects.toMatchObject({ code: 'aborted' });
  });

  it('bounds a hung lane with a deadline', async () => {
    const qa = new CodeReview({
      source: new FakeSource([source()]),
      codeReviewer: new FakeLane(() => new Promise(() => undefined)),
      architect: new FakeLane(() => architectureReport()),
      clock: new ManualClock(AT),
      timeoutMs: 100,
    });

    await expect(qa.review(request())).rejects.toMatchObject({ code: 'deadline-exceeded' });
  });

  it('reports an unavailable source without echoing its error', async () => {
    const sourcePort = new FakeSource([source()]);
    sourcePort.error = new Error('secret source failure');

    const error = await review(codeReport(), architectureReport(), { source: sourcePort })
      .review(request())
      .catch((cause: unknown) => cause);
    expect(error).toMatchObject({ code: 'source-unavailable' });
    expect((error as Error).message).not.toContain('secret');
  });

  it('rejects an invalid source snapshot', async () => {
    const sourcePort = new FakeSource([{ ...source(), sha256: 'not-a-digest' }]);

    await expect(
      review(codeReport(), architectureReport(), { source: sourcePort }).review(request()),
    ).rejects.toMatchObject({ code: 'source-unavailable' });
  });

  it('stops before source access when already aborted', async () => {
    const sourcePort = new FakeSource([source()]);
    const controller = new AbortController();
    controller.abort();

    await expect(
      review(codeReport(), architectureReport(), { source: sourcePort }).review(
        request(),
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(sourcePort.calls).toHaveLength(0);
  });

  it('stops an in-flight review without treating it as approval', async () => {
    const controller = new AbortController();
    const code = new FakeLane(() => {
      controller.abort();
      return codeReport();
    });
    const sourcePort = new FakeSource([source()]);
    const qa = new CodeReview({
      source: sourcePort,
      codeReviewer: code,
      architect: new FakeLane(() => architectureReport()),
      clock: new ManualClock(AT),
    });

    await expect(qa.review(request(), controller.signal)).rejects.toMatchObject({
      code: 'aborted',
    });
    expect(sourcePort.calls).toHaveLength(1);
  });

  it('returns a local pull-request draft without publishing it', async () => {
    const result = await review(codeReport(), architectureReport()).review(
      request({ title: 'Review the change' }),
    );

    expect(result.pullRequestDraft).toMatchObject({
      title: 'Review the change',
      base: BASE,
      head: RESULT,
      diffSha256: DIFF,
      draft: true,
      publication: 'draft-only',
    });
    expect(result.pullRequestDraft?.body).toContain('Recommendation: **approve**');
    expect(result.pullRequestDraft?.authorizedBy).toBeUndefined();
  });

  it('requires an explicit caller grant to mark a draft publish-authorized', async () => {
    await expect(
      review(codeReport(), architectureReport()).review(
        request({ title: 'Publish me', publish: true }),
      ),
    ).rejects.toMatchObject({ code: 'invalid-input' });

    await expect(
      review(codeReport(), architectureReport()).review(
        request({ title: 'Do not publish', authorizedBy: 'owner-1' }),
      ),
    ).rejects.toMatchObject({ code: 'invalid-input' });

    const result = await review(codeReport(), architectureReport()).review(
      request({ title: 'Publish me', publish: true, authorizedBy: 'owner-1' }),
    );
    expect(result.pullRequestDraft).toMatchObject({
      publication: 'authorized-not-published',
      authorizedBy: 'owner-1',
    });
  });

  it('escapes untrusted finding text and marks a truncated draft body', async () => {
    const findings = Array.from({ length: 15 }, (_, index) =>
      finding(`body-${String(index)}`, {
        severity: 'low',
        issue: `[click](https://evil.test) ${'x'.repeat(1900)}`,
        risk: `![image](https://evil.test) ${'y'.repeat(900)}`,
        fix: `Use \`safe\` text. ${'z'.repeat(900)}`,
      }),
    );
    const result = await review(codeReport(findings, 'comment'), architectureReport()).review(
      request({ title: 'Review with many findings' }),
    );

    const body = result.pullRequestDraft?.body ?? '';
    expect(body.length).toBeLessThanOrEqual(20_000);
    expect(body).toContain('_Review draft truncated at the size limit._');
    expect(body).toContain('\\[click\\]');
    expect(body).not.toContain('[click]');
    expect(body).not.toContain('![image]');
    expect(body).not.toContain('\uD800');
  });

  it('keeps an explicit PR body and validates the serialized result', async () => {
    const result = await review(codeReport(), architectureReport()).review(
      request({ title: 'Review', body: 'Exact reviewer summary.' }),
    );

    expect(result.pullRequestDraft?.body).toBe('Exact reviewer summary.');
    expect(() => reviewResultSchema.parse(result)).not.toThrow();
  });

  it('rejects persisted results that violate the exported invariants', async () => {
    const result = await review(
      codeReport([finding('one')], 'comment'),
      architectureReport(),
    ).review(request());
    expect(reviewResultSchema.safeParse(result).success).toBe(true);

    const invalid = (mutate: (copy: typeof result) => void): boolean => {
      const copy = structuredClone(result);
      mutate(copy);
      return reviewResultSchema.safeParse(copy).success;
    };

    expect(invalid((copy) => (copy.endedAt = '2024-04-30T10:00:00.000Z'))).toBe(false);
    expect(
      invalid((copy) => {
        const first = copy.findings.at(0);
        if (first === undefined) throw new Error('expected a finding');
        first.path = 'src/outside.ts';
      }),
    ).toBe(false);
    expect(invalid((copy) => (copy.counts.medium = 0))).toBe(false);
    expect(invalid((copy) => (copy.status = 'approved'))).toBe(false);
    expect(invalid((copy) => (copy.code.diffSha256 = OTHER_DIFF))).toBe(false);
    expect(invalid((copy) => (copy.code.reviewer.sessionId = AUTHOR.sessionId))).toBe(false);
  });

  it('rejects malformed requests before touching a source', async () => {
    const sourcePort = new FakeSource([source()]);
    const qa = review(codeReport(), architectureReport(), { source: sourcePort });

    await expect(qa.review({ schemaVersion: 1 })).rejects.toMatchObject({
      code: 'invalid-input',
    });
    expect(sourcePort.calls).toHaveLength(0);
  });
});
