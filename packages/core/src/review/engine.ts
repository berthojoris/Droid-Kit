import { type Reviewer } from '../domain/index.js';
import {
  isPortError,
  reviewSourceRequestSchema,
  type ClockPort,
  type ReviewLane,
  type ReviewLaneInput,
  type ReviewLanePort,
  type ReviewSourcePort,
} from '../ports/index.js';
import { gitDiffSchema } from '../ports/git.js';
import { systemClock } from '../state/index.js';

import { ReviewError } from './errors.js';
import {
  architectureReviewLaneSchema,
  codeReviewLaneSchema,
  pullRequestDraftSchema,
  REVIEW_MAX_FINDINGS,
  reviewRequestSchema,
  reviewResultSchema,
  type ArchitectureReviewLane,
  type CodeReviewLane,
  type PullRequestDraft,
  type ReviewCounts,
  type ReviewFinding,
  type ReviewRecommendation,
  type ReviewRequest,
  type ReviewResult,
  type ReviewSeverity,
  type ReviewStatus,
} from './types.js';

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

const DEFAULT_REVIEW_TIMEOUT_MS = 120_000;
const MAX_REVIEW_TIMEOUT_MS = 3_600_000;

const SEVERITY_ORDER: Readonly<Record<ReviewSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const issueCodes = (issues: readonly { path: PropertyKey[]; code: string }[]): string =>
  issues.map((issue) => `${issue.path.map(String).join('.') || '<root>'}:${issue.code}`).join(',');

const invalid = (message: string): never => {
  throw new ReviewError('invalid-input', message);
};

const parseRequest = (raw: unknown): ReviewRequest => {
  const parsed = reviewRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return invalid(`review request is invalid (${issueCodes(parsed.error.issues)})`);
  }
  return parsed.data;
};

const timestamp = (clock: ClockPort): string => {
  const now = clock.now();
  if (Number.isNaN(now.getTime())) return invalid('clock returned an invalid date');
  return now.toISOString();
};

const mapSourceFailure = (
  cause: unknown,
  callerSignal: AbortSignal,
  laneSignal: AbortSignal,
): never => {
  if (isAborted(callerSignal)) {
    throw new ReviewError('aborted', 'review was cancelled', cause);
  }
  if (isAborted(laneSignal)) {
    throw new ReviewError('deadline-exceeded', 'review deadline was reached', cause);
  }
  if (isPortError(cause) && cause.code === 'aborted') {
    throw new ReviewError('aborted', 'review was cancelled', cause);
  }
  throw new ReviewError('source-unavailable', 'review source could not be read', cause);
};

const parseSource = (raw: unknown, signal: AbortSignal) => {
  if (isAborted(signal)) throw new ReviewError('aborted', 'review was cancelled');
  const parsed = gitDiffSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ReviewError('source-unavailable', 'review source is not a valid diff');
  }
  return parsed.data;
};

const parseCodeLane = (raw: unknown): CodeReviewLane => {
  const parsed = codeReviewLaneSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ReviewError('invalid-lane', 'code review lane is invalid');
  }
  return parsed.data;
};

const parseArchitectureLane = (raw: unknown): ArchitectureReviewLane => {
  const parsed = architectureReviewLaneSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ReviewError('invalid-lane', 'architecture review lane is invalid');
  }
  return parsed.data;
};

const assertIndependent = (
  code: CodeReviewLane,
  architecture: ArchitectureReviewLane,
  author: Reviewer,
): void => {
  const sameSession = (left: Reviewer, right: Reviewer): boolean =>
    left.sessionId !== undefined &&
    right.sessionId !== undefined &&
    left.sessionId === right.sessionId;
  if (
    code.reviewer.identity === author.identity ||
    architecture.reviewer.identity === author.identity ||
    code.reviewer.identity === architecture.reviewer.identity ||
    sameSession(code.reviewer, author) ||
    sameSession(architecture.reviewer, author) ||
    sameSession(code.reviewer, architecture.reviewer)
  ) {
    throw new ReviewError(
      'independent-review-unavailable',
      'code and architecture reviews must be independent',
    );
  }
};

const assertLaneBinding = (
  lane: CodeReviewLane | ArchitectureReviewLane,
  sourceSha256: string,
  files: ReadonlySet<string>,
): void => {
  if (lane.diffSha256 !== sourceSha256) {
    throw new ReviewError('invalid-lane', 'a review lane is not bound to the reviewed diff');
  }
  const ids = new Set<string>();
  for (const finding of lane.findings) {
    if (!files.has(finding.path)) {
      throw new ReviewError('invalid-lane', 'a review finding is outside the reviewed diff');
    }
    if (ids.has(finding.id)) {
      throw new ReviewError('invalid-lane', 'a review lane has duplicate finding ids');
    }
    ids.add(finding.id);
  }
};

const flatten = (code: CodeReviewLane, architecture: ArchitectureReviewLane): ReviewFinding[] => {
  const findings: ReviewFinding[] = [
    ...code.findings.map((finding) => ({ ...finding, lane: 'code' as const })),
    ...architecture.findings.map((finding) => ({ ...finding, lane: 'architecture' as const })),
  ];
  if (findings.length > REVIEW_MAX_FINDINGS) {
    throw new ReviewError('invalid-lane', 'review has too many findings');
  }
  const ids = new Set<string>();
  for (const finding of findings) {
    if (ids.has(finding.id)) {
      throw new ReviewError('invalid-lane', 'review lanes must not reuse finding ids');
    }
    ids.add(finding.id);
  }
  return findings.sort((left, right) => {
    const bySeverity = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
    if (bySeverity !== 0) return bySeverity;
    const byLane = compareText(left.lane, right.lane);
    if (byLane !== 0) return byLane;
    const byPath = compareText(left.path, right.path);
    if (byPath !== 0) return byPath;
    if (left.line !== right.line) return left.line - right.line;
    return compareText(left.id, right.id);
  });
};

const compareText = (left: string, right: string): number =>
  left === right ? 0 : left < right ? -1 : 1;

const countFindings = (findings: readonly ReviewFinding[]): ReviewCounts => {
  const counts: ReviewCounts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
};

const outcomeFor = (
  code: CodeReviewLane,
  architecture: ArchitectureReviewLane,
): { readonly status: ReviewStatus; readonly recommendation: ReviewRecommendation } => {
  if (code.recommendation === 'request-changes' || architecture.status === 'block') {
    return { status: 'changes-requested', recommendation: 'request-changes' };
  }
  if (architecture.status === 'watch' || code.recommendation === 'comment') {
    return { status: 'commented', recommendation: 'comment' };
  }
  return { status: 'approved', recommendation: 'approve' };
};

const escapeMarkdown = (text: string): string =>
  text.replace(/\r?\n/gu, ' ').replace(/[\\`*_{}[\]()<>#+!|]/gu, '\\$&');

const renderPullRequestBody = (result: Omit<ReviewResult, 'pullRequestDraft'>): string => {
  const lines = [
    '## Oh My Droid code review',
    '',
    `Source: \`${escapeMarkdown(result.source.base)}..${escapeMarkdown(result.source.result)}\``,
    `Diff SHA-256: \`${result.source.sha256}\``,
    `Recommendation: **${result.recommendation}**`,
    '',
    `Findings: critical ${String(result.counts.critical)}, high ${String(result.counts.high)}, medium ${String(result.counts.medium)}, low ${String(result.counts.low)}`,
  ];
  for (const finding of result.findings) {
    lines.push(
      '',
      `### ${finding.severity.toUpperCase()} — \`${escapeMarkdown(finding.path)}:${String(finding.line)}\``,
      escapeMarkdown(finding.issue),
      '',
      `Risk: ${escapeMarkdown(finding.risk)}`,
      `Fix: ${escapeMarkdown(finding.fix)}`,
    );
  }
  const body = lines.join('\n');
  if (body.length <= 20_000) return body;
  const marker = '\n\n_Review draft truncated at the size limit._';
  const characters = Array.from(body);
  const available = 20_000 - Array.from(marker).length;
  return `${characters.slice(0, Math.max(0, available)).join('')}${marker}`;
};

const draftFor = (
  request: ReviewRequest,
  source: ReviewResult['source'],
  result: Omit<ReviewResult, 'pullRequestDraft'>,
): PullRequestDraft | undefined => {
  if (request.pullRequest === undefined) return undefined;
  return pullRequestDraftSchema.parse({
    title: request.pullRequest.title,
    body: request.pullRequest.body ?? renderPullRequestBody(result),
    base: source.base,
    head: source.result,
    diffSha256: source.sha256,
    draft: true,
    publication: request.pullRequest.publish === true ? 'authorized-not-published' : 'draft-only',
    ...(request.pullRequest.publish !== true || request.pullRequest.authorizedBy === undefined
      ? {}
      : { authorizedBy: request.pullRequest.authorizedBy }),
  });
};

export interface ReviewOptions {
  readonly source: ReviewSourcePort;
  readonly codeReviewer: ReviewLanePort;
  readonly architect: ReviewLanePort;
  readonly clock?: ClockPort;
  readonly timeoutMs?: number;
}

const runWithDeadline = async <T>(
  work: (signal: AbortSignal) => Promise<T>,
  callerSignal: AbortSignal,
  timeoutMs: number,
): Promise<T> => {
  if (isAborted(callerSignal)) throw new ReviewError('aborted', 'review was cancelled');
  const controller = new AbortController();
  const onAbort = (): void => {
    controller.abort();
  };
  callerSignal.addEventListener('abort', onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new ReviewError('deadline-exceeded', 'review deadline was reached'));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(controller.signal), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    callerSignal.removeEventListener('abort', onAbort);
  }
};

/**
 * Runs two independent read-only review lanes against one exact commit range. It never edits,
 * writes, merges or publishes; a pull-request draft is local text and publication is never
 * performed here. A changed diff between snapshots invalidates the whole review.
 */
export class CodeReview {
  private readonly options: ReviewOptions;
  private readonly clock: ClockPort;

  constructor(options: ReviewOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
  }

  async review(
    rawRequest: unknown,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<ReviewResult> {
    const request = parseRequest(rawRequest);
    if (isAborted(signal)) throw new ReviewError('aborted', 'review was cancelled');
    const timeoutMs = this.timeout();
    const startedAt = timestamp(this.clock);
    const sourceRequest = reviewSourceRequestSchema.parse(request.source);
    return runWithDeadline(
      async (laneSignal) => {
        const before = await this.options.source
          .snapshot(sourceRequest, laneSignal)
          .catch((cause: unknown) => mapSourceFailure(cause, signal, laneSignal));
        const source = parseSource(before, laneSignal);
        if (source.base !== request.source.base || source.result !== request.source.result) {
          throw new ReviewError(
            'source-unavailable',
            'review source does not match the request range',
          );
        }

        const laneInput = (lane: ReviewLane): ReviewLaneInput => ({
          lane,
          source: structuredClone(source),
          author: structuredClone(request.author),
          signal: laneSignal,
        });
        const [codeResult, architectureResult] = await Promise.allSettled([
          this.options.codeReviewer.review(laneInput('code')),
          this.options.architect.review(laneInput('architecture')),
        ]);
        if (isAborted(signal)) throw new ReviewError('aborted', 'review was cancelled');
        if (isAborted(laneSignal)) {
          throw new ReviewError('deadline-exceeded', 'review deadline was reached');
        }
        if (codeResult.status === 'rejected' || architectureResult.status === 'rejected') {
          const cause: unknown =
            codeResult.status === 'rejected'
              ? codeResult.reason
              : architectureResult.status === 'rejected'
                ? architectureResult.reason
                : undefined;
          if (isPortError(cause) && cause.code === 'aborted') {
            throw new ReviewError('aborted', 'review was cancelled', cause);
          }
          throw new ReviewError(
            'independent-review-unavailable',
            'an independent review lane did not return a result',
            cause,
          );
        }

        const after = await this.options.source
          .snapshot(sourceRequest, laneSignal)
          .catch((cause: unknown) => mapSourceFailure(cause, signal, laneSignal));
        const current = parseSource(after, laneSignal);
        if (
          current.base !== source.base ||
          current.result !== source.result ||
          current.sha256 !== source.sha256 ||
          current.filesChanged !== source.filesChanged ||
          current.files.length !== source.files.length ||
          !current.files.every((path, index) => path === source.files[index])
        ) {
          throw new ReviewError('source-changed', 'the reviewed diff changed during review');
        }

        const code = parseCodeLane(codeResult.value);
        const architecture = parseArchitectureLane(architectureResult.value);
        assertIndependent(code, architecture, request.author);
        const files = new Set(source.files);
        assertLaneBinding(code, source.sha256, files);
        assertLaneBinding(architecture, source.sha256, files);

        const findings = flatten(code, architecture);
        const counts = countFindings(findings);
        const outcome = outcomeFor(code, architecture);
        const endedAt = timestamp(this.clock);
        const baseResult = {
          schemaVersion: 1 as const,
          source,
          author: request.author,
          status: outcome.status,
          recommendation: outcome.recommendation,
          code,
          architecture,
          findings,
          counts,
          startedAt,
          endedAt,
        };
        let result: ReviewResult;
        try {
          result = reviewResultSchema.parse(baseResult);
        } catch (cause) {
          throw new ReviewError('invalid-lane', 'review lanes do not form a valid result', cause);
        }
        let pullRequestDraft: PullRequestDraft | undefined;
        try {
          pullRequestDraft = draftFor(request, source, result);
        } catch (cause) {
          throw new ReviewError('invalid-input', 'pull request draft is invalid', cause);
        }
        return pullRequestDraft === undefined ? result : { ...result, pullRequestDraft };
      },
      signal,
      timeoutMs,
    );
  }

  private timeout(): number {
    const value = this.options.timeoutMs ?? DEFAULT_REVIEW_TIMEOUT_MS;
    if (!Number.isInteger(value) || value < 100 || value > MAX_REVIEW_TIMEOUT_MS) {
      throw new ReviewError('invalid-input', 'review timeout is invalid');
    }
    return value;
  }
}
