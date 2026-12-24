import { randomUUID } from 'node:crypto';

import { reviewerSchema, type Reviewer } from '../domain/index.js';
import { assertPlanDigest, parsePlanArtifact, type PlanArtifact } from '../planning/index.js';
import { canonicalJson, sha256Hex } from '../state/canonical.js';

import { RalplanError } from './errors.js';
import { ralplanIterationArtifacts } from './paths.js';
import {
  RALPLAN_MAX_ITERATIONS,
  ralplanReviewInputSchema,
  ralplanReviewReceiptSchema,
  ralplanSessionSchema,
  ralplanStartInputSchema,
  type RalplanIteration,
  type RalplanReviewReceipt,
  type RalplanReviewReceiptBody,
  type RalplanSession,
  type RalplanStartInput,
  type RalplanStatus,
} from './types.js';

const invalid = (message: string): never => {
  throw new RalplanError('invalid-input', message);
};

const stateInvalid = (message: string): never => {
  throw new RalplanError('state-invalid', message);
};

const parseStartInput = (raw: unknown): RalplanStartInput => {
  const parsed = ralplanStartInputSchema.safeParse(raw);
  if (!parsed.success) {
    const details = parsed.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`)
      .join('; ');
    return invalid(details);
  }
  return parsed.data;
};

const parsePlan = (raw: unknown, message: string): PlanArtifact => {
  try {
    return parsePlanArtifact(raw);
  } catch {
    throw new RalplanError('state-invalid', message);
  }
};

const parseInputPlan = (raw: unknown): PlanArtifact => {
  try {
    return parsePlanArtifact(raw);
  } catch {
    throw new RalplanError('invalid-input', 'plan artifact is invalid');
  }
};

const requireNow = (now: Date): string => {
  if (Number.isNaN(now.getTime())) return invalid('clock returned an invalid date');
  return now.toISOString();
};

const assertPlanBytes = (plan: PlanArtifact, markdown: string): void => {
  try {
    assertPlanDigest(plan, markdown);
  } catch {
    throw new RalplanError('invalid-input', 'plan bytes do not match the recorded digest');
  }
};

const sameReviewer = (left: Reviewer, right: Reviewer): boolean =>
  left.identity === right.identity &&
  (left.sessionId === undefined ||
    right.sessionId === undefined ||
    left.sessionId === right.sessionId);

const sameIdentity = (left: Reviewer, right: Reviewer): boolean => left.identity === right.identity;

const distinctReviewers = (session: Pick<RalplanSession, 'reviewers'>): void => {
  const { planner, architect, critic } = session.reviewers;
  if (
    sameIdentity(planner, architect) ||
    sameIdentity(planner, critic) ||
    sameIdentity(architect, critic)
  ) {
    throw new RalplanError(
      'self-approval',
      'planner, architect and critic must be distinct sessions',
    );
  }
};

export const parseRalplanReceipt = (raw: unknown): RalplanReviewReceipt => {
  const parsed = ralplanReviewReceiptSchema.safeParse(raw);
  if (!parsed.success) {
    throw new RalplanError('state-invalid', 'review receipt is invalid');
  }
  const { receiptSha256, ...body } = parsed.data;
  if (sha256Hex(canonicalJson(body)) !== receiptSha256) {
    throw new RalplanError('state-invalid', 'review receipt digest does not match');
  }
  return parsed.data;
};

const receiptForRole = (
  iteration: RalplanIteration,
  role: RalplanReviewReceipt['role'],
): RalplanReviewReceipt | undefined => {
  switch (role) {
    case 'user-draft':
      return iteration.userDraft;
    case 'architect':
      return iteration.architect;
    case 'critic':
      return iteration.critic;
    case 'user-final':
      return iteration.userFinal;
  }
};

const assertReceiptBindings = (session: RalplanSession, iteration: RalplanIteration): void => {
  const roles: readonly RalplanReviewReceipt['role'][] = [
    'user-draft',
    'architect',
    'critic',
    'user-final',
  ];
  for (const role of roles) {
    const receipt = receiptForRole(iteration, role);
    if (receipt === undefined) continue;
    if (
      receipt.role !== role ||
      receipt.planId !== session.planId ||
      receipt.planRevision !== iteration.planRevision ||
      receipt.planSha256 !== iteration.planSha256 ||
      receipt.iteration !== iteration.index
    ) {
      stateInvalid('review receipt does not bind the current plan iteration');
    }
    if (
      !sameReviewer(receipt.author, session.reviewers.planner) ||
      (role === 'architect' && !sameReviewer(receipt.reviewer, session.reviewers.architect)) ||
      (role === 'critic' && !sameReviewer(receipt.reviewer, session.reviewers.critic)) ||
      (role !== 'architect' &&
        role !== 'critic' &&
        (sameIdentity(receipt.reviewer, session.reviewers.planner) ||
          sameIdentity(receipt.reviewer, session.reviewers.architect) ||
          sameIdentity(receipt.reviewer, session.reviewers.critic)))
    ) {
      throw new RalplanError('self-approval', 'review receipt violates reviewer independence');
    }
  }
};

const assertIterationSequence = (session: RalplanSession): void => {
  for (const [offset, iteration] of session.iterations.entries()) {
    assertReceiptBindings(session, iteration);
    const userDraft = iteration.userDraft;
    const architect = iteration.architect;
    const critic = iteration.critic;
    const userFinal = iteration.userFinal;
    const hasArchitectApproval = architect?.verdict === 'approve';
    const hasCriticApproval = critic?.verdict === 'approve';
    const hasInteractiveDraftApproval =
      session.mode !== 'interactive' || userDraft?.verdict === 'approve';
    switch (iteration.status) {
      case 'draft-review':
        if (
          userDraft !== undefined ||
          architect !== undefined ||
          critic !== undefined ||
          userFinal !== undefined
        ) {
          stateInvalid('draft-review iteration has unexpected receipts');
        }
        break;
      case 'architect-review':
        if (
          architect !== undefined ||
          critic !== undefined ||
          userFinal !== undefined ||
          !hasInteractiveDraftApproval
        ) {
          stateInvalid('architect-review iteration has an invalid receipt sequence');
        }
        break;
      case 'critic-review':
        if (
          !hasArchitectApproval ||
          !hasInteractiveDraftApproval ||
          critic !== undefined ||
          userFinal !== undefined
        ) {
          stateInvalid('critic-review iteration requires an architect approval');
        }
        break;
      case 'awaiting-final':
        if (
          !hasArchitectApproval ||
          !hasCriticApproval ||
          !hasInteractiveDraftApproval ||
          userFinal !== undefined
        ) {
          stateInvalid('awaiting-final iteration requires architect and critic approvals');
        }
        break;
      case 'approved':
      case 'planned':
        if (!hasArchitectApproval || !hasCriticApproval || !hasInteractiveDraftApproval) {
          stateInvalid('approved iteration requires architect and critic approvals');
        }
        if (session.mode === 'interactive' && userFinal?.verdict !== 'approve') {
          stateInvalid('interactive approval requires final user approval');
        }
        if (session.mode !== 'interactive' && userFinal !== undefined) {
          stateInvalid('non-interactive approval cannot have final user approval');
        }
        break;
      case 'revision-required':
      case 'blocked': {
        const offending =
          userDraft?.verdict === 'reject' ||
          userDraft?.verdict === 'blocked' ||
          architect?.verdict === 'reject' ||
          architect?.verdict === 'blocked' ||
          critic?.verdict === 'reject' ||
          critic?.verdict === 'blocked' ||
          userFinal?.verdict === 'reject' ||
          userFinal?.verdict === 'blocked';
        if (!offending) stateInvalid('revision iteration has no rejecting receipt');
        break;
      }
    }
    if (offset === session.iterations.length - 1) {
      if (iteration.status !== session.status) {
        stateInvalid('session status does not match the current iteration');
      }
    }
  }
  const current = session.iterations[session.currentIteration - 1];
  if (current === undefined) return stateInvalid('current iteration is missing');
  for (const [index, iteration] of session.iterations.entries()) {
    if (index === 0) continue;
    const previous = session.iterations[index - 1];
    if (previous === undefined || iteration.planRevision !== previous.planRevision + 1) {
      stateInvalid('plan revisions must advance by one per ralplan iteration');
    }
  }
  if (session.status === 'blocked') {
    if (
      (session.blockedReason === 'iteration-cap' &&
        session.currentIteration !== session.maxIterations) ||
      (session.blockedReason === 'architect' && current.architect?.verdict !== 'blocked') ||
      (session.blockedReason === 'critic' && current.critic?.verdict !== 'blocked') ||
      (session.blockedReason === 'user' &&
        current.userDraft?.verdict !== 'blocked' &&
        current.userFinal?.verdict !== 'blocked')
    ) {
      stateInvalid('blocked reason does not match the current iteration');
    }
  }
  if (session.status === 'approved') {
    const architect = current.architect;
    const critic = current.critic;
    if (
      architect === undefined ||
      critic === undefined ||
      session.handoff === undefined ||
      session.handoff.planRevision !== current.planRevision ||
      session.handoff.planSha256 !== current.planSha256 ||
      session.handoff.architectReceiptId !== architect.receiptId ||
      session.handoff.criticReceiptId !== critic.receiptId ||
      (session.mode === 'interactive' &&
        current.userFinal !== undefined &&
        session.handoff.userReceiptId !== current.userFinal.receiptId)
    ) {
      stateInvalid('approved session has an incomplete handoff');
    }
  }
};

export const parseRalplanSession = (raw: unknown): RalplanSession => {
  const parsed = ralplanSessionSchema.safeParse(raw);
  if (!parsed.success) {
    throw new RalplanError('state-invalid', 'ralplan session is invalid');
  }
  const session = parsed.data;
  distinctReviewers(session);
  const plan = parsePlan(session.plan, 'ralplan session embeds an invalid plan');
  if (plan.plan.planId !== session.planId || plan.plan.runId !== session.runId) {
    stateInvalid('ralplan session plan identity does not match');
  }
  const current = session.iterations[session.currentIteration - 1];
  if (current === undefined) return stateInvalid('ralplan current iteration is missing');
  if (
    current.planRevision !== plan.plan.revision ||
    current.planSha256 !== plan.plan.sha256 ||
    current.status !== session.status
  ) {
    stateInvalid('ralplan current iteration does not match the embedded plan');
  }
  if (
    session.mode !== 'interactive' &&
    session.iterations.some((iteration) => iteration.userDraft !== undefined)
  ) {
    stateInvalid('non-interactive sessions cannot carry a draft user approval');
  }
  if (session.status === 'approved' && session.plan.plan.status !== 'draft') {
    stateInvalid('an approved ralplan must still reference a draft plan');
  }
  assertIterationSequence(session);
  return session;
};

export interface RalplanCreatedSession {
  readonly session: RalplanSession;
}

export const createRalplan = (
  projectRoot: string,
  rawPlan: PlanArtifact,
  markdown: string,
  rawInput: unknown,
  now: Date,
  newSessionId: () => string = () => randomUUID(),
): RalplanCreatedSession => {
  const at = requireNow(now);
  const plan = parseInputPlan(rawPlan);
  const input = parseStartInput(rawInput);
  if (plan.plan.planId !== input.planId) return invalid('start plan does not match planId');
  if (plan.plan.status !== 'draft') return invalid('ralplan can only review a draft plan');
  assertPlanBytes(plan, markdown);
  const sessionReviewers = {
    planner: reviewerSchema.parse(input.reviewers.planner),
    architect: reviewerSchema.parse(input.reviewers.architect),
    critic: reviewerSchema.parse(input.reviewers.critic),
  };
  distinctReviewers({ reviewers: sessionReviewers });
  const status: RalplanStatus = input.mode === 'interactive' ? 'draft-review' : 'architect-review';
  const snapshot = ralplanIterationArtifacts(projectRoot, input.planId, 1);
  const iteration: RalplanIteration = {
    index: 1,
    planRevision: plan.plan.revision,
    planSha256: plan.plan.sha256,
    snapshotPath: snapshot.planMarkdownPath,
    status,
  };
  const sessionId = newSessionId();
  const session = ralplanSessionSchema.parse({
    schemaVersion: 1,
    sessionId,
    planId: plan.plan.planId,
    runId: plan.plan.runId,
    parentSessionId: input.parentSessionId,
    mode: input.mode,
    reviewers: sessionReviewers,
    maxIterations: input.maxIterations ?? RALPLAN_MAX_ITERATIONS,
    currentIteration: 1,
    status,
    plan,
    iterations: [iteration],
    executionAuthorized: false,
    createdAt: at,
    updatedAt: at,
  });
  distinctReviewers(session);
  return { session: parseRalplanSession(session) };
};

export interface RecordedRalplanReview {
  readonly session: RalplanSession;
  readonly receipt: RalplanReviewReceipt;
}

const expectedRoleStatus: Readonly<Record<RalplanReviewReceipt['role'], RalplanStatus>> = {
  'user-draft': 'draft-review',
  architect: 'architect-review',
  critic: 'critic-review',
  'user-final': 'awaiting-final',
};

const blockReason = (role: RalplanReviewReceipt['role']): 'architect' | 'critic' | 'user' => {
  if (role === 'architect') return 'architect';
  if (role === 'critic') return 'critic';
  return 'user';
};

const finalizeSession = (
  session: RalplanSession,
  iteration: RalplanIteration,
  at: string,
): { status: RalplanStatus; handoff?: RalplanSession['handoff'] } => {
  const architect = iteration.architect;
  const critic = iteration.critic;
  if (architect?.verdict !== 'approve' || critic?.verdict !== 'approve') {
    throw new RalplanError('invalid-transition', 'both reviews must approve before handoff');
  }
  if (session.mode === 'advisory') {
    return { status: 'planned' };
  }
  return {
    status: 'approved',
    handoff: {
      schemaVersion: 1,
      authorized: true,
      source: 'ralplan',
      planId: session.planId,
      planRevision: iteration.planRevision,
      planSha256: iteration.planSha256,
      architectReceiptId: architect.receiptId,
      criticReceiptId: critic.receiptId,
      ...(iteration.userFinal === undefined
        ? {}
        : { userReceiptId: iteration.userFinal.receiptId }),
      authorizedAt: at,
    },
  };
};

export const recordRalplanReview = (
  rawSession: RalplanSession,
  rawInput: unknown,
  now: Date,
  newReceiptId: () => string = () => `rvp-${randomUUID()}`,
): RecordedRalplanReview => {
  const at = requireNow(now);
  const session = parseRalplanSession(rawSession);
  const parsedInput = ralplanReviewInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    return invalid('review input is invalid');
  }
  const input = parsedInput.data;
  const current = session.iterations[session.currentIteration - 1];
  if (current === undefined) return stateInvalid('ralplan current iteration is missing');
  if (
    input.iteration !== session.currentIteration ||
    input.planRevision !== current.planRevision ||
    input.planSha256 !== current.planSha256
  ) {
    throw new RalplanError(
      'stale-receipt',
      'review receipt does not bind the current plan revision and bytes',
    );
  }
  if (session.status !== expectedRoleStatus[input.role]) {
    throw new RalplanError(
      'invalid-transition',
      `${input.role} review is not allowed in ${session.status}`,
    );
  }
  if (input.verdict !== 'approve' && input.findings.length === 0) {
    return invalid('a non-approving review must record at least one finding');
  }
  if (
    session.mode === 'deliberate' &&
    (input.role === 'architect' || input.role === 'critic') &&
    input.deliberateReview === undefined
  ) {
    return invalid(
      'deliberate mode requires pre-mortem, architecture, observability and test matrix',
    );
  }
  const planner = session.reviewers.planner;
  const expectedReviewer =
    input.role === 'architect'
      ? session.reviewers.architect
      : input.role === 'critic'
        ? session.reviewers.critic
        : undefined;
  if (expectedReviewer === undefined) {
    if (
      sameIdentity(input.reviewer, planner) ||
      sameIdentity(input.reviewer, session.reviewers.architect) ||
      sameIdentity(input.reviewer, session.reviewers.critic)
    ) {
      throw new RalplanError('self-approval', 'the user reviewer must be independent');
    }
  } else if (sameIdentity(input.reviewer, planner)) {
    throw new RalplanError('self-approval', 'a planner cannot review their own draft');
  } else if (!sameReviewer(input.reviewer, expectedReviewer)) {
    throw new RalplanError('reviewer-mismatch', 'reviewer does not match the assigned role');
  }

  const body: RalplanReviewReceiptBody = {
    schemaVersion: 1,
    receiptId: newReceiptId(),
    planId: session.planId,
    planRevision: current.planRevision,
    planSha256: current.planSha256,
    iteration: current.index,
    role: input.role,
    verdict: input.verdict,
    reviewer: input.reviewer,
    author: planner,
    findings: input.findings,
    ...(input.deliberateReview === undefined ? {} : { deliberateReview: input.deliberateReview }),
    reviewedAt: at,
  };
  const receipt: RalplanReviewReceipt = {
    ...body,
    receiptSha256: sha256Hex(canonicalJson(body)),
  };
  const parsedReceipt = parseRalplanReceipt(receipt);
  const withReceipt: RalplanIteration =
    input.role === 'user-draft'
      ? { ...current, userDraft: parsedReceipt }
      : input.role === 'architect'
        ? { ...current, architect: parsedReceipt }
        : input.role === 'critic'
          ? { ...current, critic: parsedReceipt }
          : { ...current, userFinal: parsedReceipt };
  let nextStatus: RalplanStatus = current.status;
  let nextBlockedReason: RalplanSession['blockedReason'];
  let handoff: RalplanSession['handoff'];
  if (input.verdict === 'approve') {
    switch (input.role) {
      case 'user-draft':
        nextStatus = 'architect-review';
        break;
      case 'architect':
        nextStatus = 'critic-review';
        break;
      case 'critic': {
        if (session.mode === 'interactive') {
          nextStatus = 'awaiting-final';
        } else {
          const finalized = finalizeSession(session, withReceipt, at);
          nextStatus = finalized.status;
          handoff = finalized.handoff;
        }
        break;
      }
      case 'user-final': {
        const finalized = finalizeSession(session, withReceipt, at);
        nextStatus = finalized.status;
        handoff = finalized.handoff;
        break;
      }
    }
  } else if (input.verdict === 'blocked') {
    nextStatus = 'blocked';
    nextBlockedReason = blockReason(input.role);
  } else if (current.index >= session.maxIterations) {
    nextStatus = 'blocked';
    nextBlockedReason = 'iteration-cap';
  } else {
    nextStatus = 'revision-required';
  }
  const updatedIteration: RalplanIteration = { ...withReceipt, status: nextStatus };
  const updatedSession = {
    ...session,
    status: nextStatus,
    currentIteration: session.currentIteration,
    plan: session.plan,
    iterations: [...session.iterations.slice(0, -1), updatedIteration],
    executionAuthorized: nextStatus === 'approved',
    ...(handoff === undefined ? {} : { handoff }),
    ...(nextBlockedReason === undefined ? {} : { blockedReason: nextBlockedReason }),
    updatedAt: at,
  };
  return { session: parseRalplanSession(updatedSession), receipt: parsedReceipt };
};

export const reviseRalplan = (
  rawSession: RalplanSession,
  rawNextPlan: PlanArtifact,
  markdown: string,
  projectRoot: string,
  now: Date,
): RalplanCreatedSession => {
  const at = requireNow(now);
  const session = parseRalplanSession(rawSession);
  if (session.status !== 'revision-required') {
    throw new RalplanError('invalid-transition', 'only a revision-required plan can be revised');
  }
  const nextPlan = parseInputPlan(rawNextPlan);
  if (
    nextPlan.plan.planId !== session.planId ||
    nextPlan.plan.runId !== session.runId ||
    nextPlan.plan.status !== 'draft' ||
    nextPlan.plan.revision !== session.plan.plan.revision + 1 ||
    nextPlan.plan.path !== session.plan.plan.path
  ) {
    throw new RalplanError('invalid-transition', 'revised plan does not advance the same plan');
  }
  assertPlanBytes(nextPlan, markdown);
  if (session.currentIteration >= session.maxIterations) {
    throw new RalplanError('invalid-transition', 'iteration cap reached');
  }
  const nextIteration = session.currentIteration + 1;
  const snapshot = ralplanIterationArtifacts(projectRoot, session.planId, nextIteration);
  const status: RalplanStatus =
    session.mode === 'interactive' ? 'draft-review' : 'architect-review';
  const iteration: RalplanIteration = {
    index: nextIteration,
    planRevision: nextPlan.plan.revision,
    planSha256: nextPlan.plan.sha256,
    snapshotPath: snapshot.planMarkdownPath,
    status,
  };
  const updated = ralplanSessionSchema.parse({
    ...session,
    currentIteration: nextIteration,
    status,
    plan: nextPlan,
    iterations: [...session.iterations, iteration],
    executionAuthorized: false,
    updatedAt: at,
  });
  return { session: parseRalplanSession(updated) };
};
