import path from 'node:path';

import { z } from 'zod';

import {
  authorizePlanExecution,
  buildPlanSummary,
  parsePlanCard,
  type PlanCard,
} from '../conformance/index.js';
import { taskIdSchema } from '../domain/index.js';
import {
  GoalError,
  assertPlanBinding,
  goalRecordSchema,
  type GoalRecord,
  type GoalStore,
} from '../goal/index.js';
import { interviewArtifacts } from '../interview/index.js';
import { assertPlanDigest, planArtifacts } from '../planning/index.js';
import { canonicalJson, sha256Hex } from '../state/canonical.js';
import { ultragoalRunStatusSchema, type UltragoalRunResult } from '../ultragoal/index.js';

import { AutopilotError } from './errors.js';
import {
  autopilotConfigSchema,
  autopilotInterviewHandoffSchema,
  autopilotPlanHandoffSchema,
  autopilotQaVerdictSchema,
  autopilotRequestSchema,
  type AutopilotInterviewHandoff,
  type AutopilotInterviewInput,
  type AutopilotOptions,
  type AutopilotPhase,
  type AutopilotPhaseRecord,
  type AutopilotPhases,
  type AutopilotPlanHandoff,
  type AutopilotPlanInput,
  type AutopilotQaInput,
  type AutopilotQaVerdict,
  type AutopilotReplanFeedback,
  type AutopilotReplanScope,
  type AutopilotRequest,
  type AutopilotRunResult,
  type AutopilotRunStatus,
} from './types.js';

const executionHandoffSchema = z.strictObject({
  goal: goalRecordSchema,
  status: ultragoalRunStatusSchema,
  executedTaskIds: z
    .array(taskIdSchema)
    .max(256)
    .refine((ids) => new Set(ids).size === ids.length, 'executed task ids must be unique'),
  remainingTaskIds: z
    .array(taskIdSchema)
    .max(256)
    .refine((ids) => new Set(ids).size === ids.length, 'remaining task ids must be unique'),
});

const isAborted = (signal: AbortSignal): boolean => signal.aborted;

const prerequisite = (message: string, cause?: unknown): never => {
  throw new AutopilotError('prerequisite', message, cause === undefined ? {} : { cause });
};

const aborted = (): AutopilotError =>
  new AutopilotError('aborted', 'the autopilot run was cancelled');

const uniqueSorted = (values: readonly string[]): readonly string[] => [...new Set(values)].sort();

const sameIds = (left: readonly string[], right: readonly string[]): boolean => {
  const a = uniqueSorted(left);
  const b = uniqueSorted(right);
  return a.length === b.length && a.every((value, index) => value === b[index]);
};

const normalizedRoot = (request: AutopilotRequest): AutopilotRequest => ({
  ...request,
  projectRoot: path.normalize(request.projectRoot),
  repoFacts: [...request.repoFacts],
});

const goalLoadFailure = (cause: unknown): AutopilotError => {
  if (cause instanceof GoalError && cause.code === 'io') {
    return new AutopilotError('io', 'the execution goal cannot be read', { cause });
  }
  return new AutopilotError('prerequisite', 'the execution goal is unavailable', { cause });
};

const parseInterviewHandoff = (
  raw: unknown,
  request: AutopilotRequest,
): AutopilotInterviewHandoff => {
  const parsed = autopilotInterviewHandoffSchema.safeParse(raw);
  if (!parsed.success) return prerequisite('the interview phase returned an invalid handoff');
  const { session, markdown } = parsed.data;
  const spec = session.spec;
  if (session.status !== 'complete' || spec === undefined) {
    return prerequisite('the interview phase did not return a finalized spec');
  }
  if (session.parentSessionId !== request.parentSessionId) {
    return prerequisite('the interview handoff belongs to a different parent session');
  }
  if (path.normalize(session.projectRoot) !== request.projectRoot) {
    return prerequisite('the interview handoff belongs to a different project root');
  }
  if (session.brief !== request.brief || session.profile !== request.profile) {
    return prerequisite('the interview handoff does not match the requested brief and profile');
  }
  const expected = interviewArtifacts(request.projectRoot, session.interviewId);
  if (path.normalize(spec.path) !== path.normalize(expected.specPath)) {
    return prerequisite('the finalized spec path is not the interview artifact path');
  }
  if (
    spec.sha256 !== sha256Hex(markdown) ||
    spec.sizeBytes !== Buffer.byteLength(markdown, 'utf8')
  ) {
    return prerequisite('the finalized spec bytes do not match the recorded digest');
  }
  return { session, markdown };
};

const parsePlanHandoff = (
  raw: unknown,
  request: AutopilotRequest,
  interview: AutopilotInterviewHandoff,
): AutopilotPlanHandoff => {
  const parsed = autopilotPlanHandoffSchema.safeParse(raw);
  if (!parsed.success) return prerequisite('the plan phase returned an invalid handoff');
  let card: PlanCard;
  try {
    card = parsePlanCard(parsed.data.card);
    assertPlanDigest(parsed.data.artifact, parsed.data.markdown);
  } catch (cause) {
    return prerequisite('the plan handoff failed its artifact or card checks', cause);
  }
  const artifact = parsed.data.artifact;
  if (artifact.plan.runId !== request.runId) {
    return prerequisite('the plan handoff belongs to a different run');
  }
  if (artifact.mode !== 'review' || !artifact.reviewRequired) {
    return prerequisite('the autopilot plan must require independent review');
  }
  const expected = planArtifacts(request.projectRoot, artifact.plan.planId);
  if (path.normalize(artifact.plan.path) !== path.normalize(expected.markdownPath)) {
    return prerequisite('the plan path is not the plan artifact path');
  }
  const source = artifact.sourceInterview;
  const spec = interview.session.spec;
  if (source === undefined || spec === undefined) {
    return prerequisite('the plan must cite the finalized interview spec');
  }
  if (
    source.interviewId !== interview.session.interviewId ||
    source.parentSessionId !== request.parentSessionId ||
    source.specSha256 !== spec.sha256
  ) {
    return prerequisite('the plan does not bind the current interview spec');
  }
  if (
    card.plan.planId !== artifact.plan.planId ||
    card.plan.runId !== artifact.plan.runId ||
    card.plan.revision !== artifact.plan.revision ||
    card.plan.sha256 !== artifact.plan.sha256
  ) {
    return prerequisite('the card does not bind the plan revision and bytes');
  }
  if (card.plan.runId !== request.runId) return prerequisite('the card belongs to a different run');
  if (canonicalJson(buildPlanSummary(artifact)) !== canonicalJson(card.plan)) {
    return prerequisite('the card summary does not match the plan artifact');
  }
  if (!card.review.required || card.review.state !== 'approved') {
    return prerequisite('the plan card does not carry an approved independent review');
  }
  try {
    authorizePlanExecution(card);
  } catch (cause) {
    return prerequisite('the plan card does not authorize execution', cause);
  }
  return { artifact, markdown: parsed.data.markdown, card };
};

const parseQaVerdict = (raw: unknown, card: PlanCard, goal: GoalRecord): AutopilotQaVerdict => {
  const parsed = autopilotQaVerdictSchema.safeParse(raw);
  if (!parsed.success) return prerequisite('the qa phase returned an invalid verdict');
  const verdict = parsed.data;
  if (
    verdict.goalId !== goal.goalId ||
    verdict.planRevision !== card.plan.revision ||
    verdict.planSha256 !== card.plan.sha256 ||
    verdict.cardSha256 !== card.cardSha256
  ) {
    return prerequisite('the qa verdict is not bound to the completed goal and plan');
  }
  return verdict;
};

export class Autopilot {
  private readonly request: AutopilotRequest;
  private readonly store: GoalStore;
  private readonly phases: AutopilotPhases;
  private readonly maxReplans: number;
  private active: Promise<AutopilotRunResult> | undefined;

  constructor(options: AutopilotOptions) {
    const parsedRequest = autopilotRequestSchema.safeParse(options.request);
    if (!parsedRequest.success) {
      throw new AutopilotError('invalid-input', 'autopilot request is invalid');
    }
    this.request = normalizedRoot(parsedRequest.data);

    const parsedConfig = autopilotConfigSchema.safeParse({
      maxReplans: options.maxReplans ?? 2,
    });
    if (!parsedConfig.success) {
      throw new AutopilotError('invalid-input', 'autopilot replan limit is invalid');
    }
    this.maxReplans = parsedConfig.data.maxReplans;
    this.phases = options.phases;
    this.store = options.goalStore;
  }

  /**
   * Runs the mandatory interview -> plan -> execute -> qa chain. A second call while this instance
   * is active is rejected rather than queued; phase drivers own their own deadlines and cleanup.
   */
  run(signal?: AbortSignal): Promise<AutopilotRunResult> {
    if (this.active !== undefined) {
      return Promise.reject(new AutopilotError('busy', 'an autopilot run is already active'));
    }
    const effective = signal ?? new AbortController().signal;
    const run = this.runOne(effective);
    this.active = run;
    return run.finally(() => {
      if (this.active === run) this.active = undefined;
    });
  }

  private async invoke<T>(
    phase: AutopilotPhase,
    signal: AbortSignal,
    action: () => Promise<T>,
  ): Promise<T> {
    if (isAborted(signal)) throw aborted();
    try {
      const value = await action();
      if (isAborted(signal)) throw aborted();
      return value;
    } catch (cause) {
      if (cause instanceof AutopilotError && cause.code === 'aborted') throw cause;
      if (isAborted(signal)) throw aborted();
      throw new AutopilotError('phase-failed', `the ${phase} phase failed`, { cause });
    }
  }

  private async verifyExecution(
    raw: unknown,
    request: AutopilotRequest,
    card: PlanCard,
  ): Promise<UltragoalRunResult> {
    const parsed = executionHandoffSchema.safeParse(raw);
    if (!parsed.success) return prerequisite('the execution phase returned an invalid handoff');
    let goal: GoalRecord;
    try {
      goal = await this.store.load(parsed.data.goal.goalId);
    } catch (cause) {
      throw goalLoadFailure(cause);
    }
    if (goal.runId !== request.runId) {
      return prerequisite('the execution goal belongs to a different run');
    }
    try {
      assertPlanBinding(goal, card);
    } catch (cause) {
      return prerequisite('the execution goal is not bound to the approved plan', cause);
    }
    const remaining = goal.tasks
      .filter((task) => task.status !== 'completed' && task.status !== 'superseded')
      .map((task) => task.id);
    if (!sameIds(remaining, parsed.data.remainingTaskIds)) {
      return prerequisite('the execution remaining task ids do not match the goal');
    }
    const taskIds = new Set(goal.tasks.map((task) => task.id));
    if (parsed.data.executedTaskIds.some((taskId) => !taskIds.has(taskId))) {
      return prerequisite('the execution result names a task outside the goal');
    }
    if (parsed.data.status === 'completed') {
      if (goal.status !== 'completed' || goal.completion === undefined) {
        return prerequisite('the execution phase reported completion for an open goal');
      }
      if (goal.completion.planCardSha256 !== card.cardSha256) {
        return prerequisite('the completed goal does not bind the approved plan card');
      }
    } else {
      if (goal.status !== 'active')
        return prerequisite('the execution phase reported an open goal');
      if (remaining.length === 0) {
        return prerequisite(
          'the execution phase reported a non-completed result without remaining work',
        );
      }
    }
    return {
      goal,
      status: parsed.data.status,
      executedTaskIds: [...parsed.data.executedTaskIds],
      remainingTaskIds: [...parsed.data.remainingTaskIds],
    };
  }

  private async runOne(signal: AbortSignal): Promise<AutopilotRunResult> {
    if (isAborted(signal)) throw aborted();
    const phases: AutopilotPhaseRecord[] = [];
    let step: AutopilotPhase = 'interview';
    let cycle = 1;
    let replans = 0;
    let feedback: AutopilotReplanFeedback | undefined;
    let interview: AutopilotInterviewHandoff | undefined;
    let plan: AutopilotPlanHandoff | undefined;
    let execution: UltragoalRunResult | undefined;
    let qa: AutopilotQaVerdict | undefined;

    const finish = (
      status: AutopilotRunStatus,
      blockers: readonly string[] = [],
    ): AutopilotRunResult => ({
      request: this.request,
      status,
      cycles: cycle,
      replans,
      phases: [...phases],
      ...(interview === undefined ? {} : { interview }),
      ...(plan === undefined ? {} : { plan }),
      ...(execution === undefined ? {} : { execution }),
      ...(qa === undefined ? {} : { qa }),
      blockers,
    });

    for (;;) {
      if (isAborted(signal)) throw aborted();
      switch (step) {
        case 'interview': {
          const previous = interview;
          const input: AutopilotInterviewInput = {
            request: this.request,
            cycle,
            signal,
            ...(previous === undefined ? {} : { previous }),
            ...(feedback === undefined ? {} : { feedback }),
          };
          const raw = await this.invoke('interview', signal, () =>
            this.phases.interview.run(input),
          );
          const next = parseInterviewHandoff(raw, this.request);
          phases.push({ phase: 'interview', cycle });
          interview = next;
          if (
            feedback?.scope === 'interview' &&
            previous?.session.spec?.sha256 === next.session.spec?.sha256
          ) {
            return finish('blocked', ['the replan did not change the interview spec']);
          }
          step = 'plan';
          break;
        }
        case 'plan': {
          if (interview === undefined) {
            throw new AutopilotError('prerequisite', 'the interview handoff is missing');
          }
          const previous = plan;
          const input: AutopilotPlanInput = {
            request: this.request,
            interview,
            cycle,
            signal,
            ...(previous === undefined ? {} : { previous }),
            ...(feedback === undefined ? {} : { feedback }),
          };
          const raw = await this.invoke('plan', signal, () => this.phases.plan.run(input));
          const next = parsePlanHandoff(raw, this.request, interview);
          phases.push({ phase: 'plan', cycle });
          plan = next;
          if (
            previous !== undefined &&
            previous.artifact.plan.sha256 === next.artifact.plan.sha256
          ) {
            return finish('blocked', ['the replan did not change the plan bytes']);
          }
          step = 'execute';
          break;
        }
        case 'execute': {
          if (interview === undefined) {
            throw new AutopilotError('prerequisite', 'the interview handoff is missing');
          }
          if (plan === undefined) {
            throw new AutopilotError('prerequisite', 'the plan handoff is missing');
          }
          const input = {
            request: this.request,
            interview,
            plan,
            cycle,
            signal,
          };
          const raw = await this.invoke('execute', signal, () => this.phases.execute.run(input));
          const result = await this.verifyExecution(raw, this.request, plan.card);
          phases.push({ phase: 'execute', cycle });
          execution = result;
          if (result.status !== 'completed') {
            return finish(result.status, [
              result.status === 'blocked'
                ? 'the execution phase reported blocked work'
                : 'the execution phase failed',
            ]);
          }
          step = 'qa';
          break;
        }
        case 'qa': {
          if (interview === undefined) {
            throw new AutopilotError('prerequisite', 'the interview handoff is missing');
          }
          if (plan === undefined) {
            throw new AutopilotError('prerequisite', 'the plan handoff is missing');
          }
          if (execution === undefined) {
            throw new AutopilotError('prerequisite', 'the execution handoff is missing');
          }
          const input: AutopilotQaInput = {
            request: this.request,
            interview,
            plan,
            execution,
            cycle,
            signal,
          };
          const raw = await this.invoke('qa', signal, () => this.phases.qa.run(input));
          const verdict = parseQaVerdict(raw, plan.card, execution.goal);
          phases.push({ phase: 'qa', cycle });
          qa = verdict;
          if (verdict.status === 'passed') return finish('completed');
          if (verdict.status === 'failed') {
            return finish('failed', ['the QA phase failed']);
          }
          if (verdict.status === 'blocked') {
            return finish('blocked', ['the QA phase reported a blocker']);
          }
          const scope: AutopilotReplanScope | undefined = verdict.replanScope;
          if (scope === undefined) {
            return prerequisite('the QA replan verdict does not name a scope');
          }
          if (replans >= this.maxReplans) {
            return finish('blocked', ['the autopilot replan budget is exhausted']);
          }
          replans += 1;
          cycle += 1;
          execution = undefined;
          qa = undefined;
          feedback = {
            scope,
            summary: verdict.summary,
            evidenceIds: [...verdict.evidenceIds],
          };
          step = scope === 'interview' ? 'interview' : 'plan';
          break;
        }
      }
    }
  }
}
