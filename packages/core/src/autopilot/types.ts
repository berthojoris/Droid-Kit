import { z } from 'zod';

import {
  absolutePathSchema,
  evidenceIdSchema,
  nonNegativeIntSchema,
  runIdSchema,
  sha256Schema,
} from '../domain/index.js';
import { planCardSchema, type PlanCard } from '../conformance/index.js';
import { goalIdSchema, type GoalStore } from '../goal/index.js';
import {
  interviewBriefSchema,
  interviewFactSchema,
  interviewProfileSchema,
  interviewSessionSchema,
  parentSessionIdSchema,
  type InterviewSession,
} from '../interview/index.js';
import { planArtifactSchema, type PlanArtifact } from '../planning/index.js';
import type { UltragoalRunResult } from '../ultragoal/index.js';

export const AUTOPILOT_PHASES = ['interview', 'plan', 'execute', 'qa'] as const;
export const autopilotPhaseSchema = z.enum(AUTOPILOT_PHASES);
export type AutopilotPhase = z.infer<typeof autopilotPhaseSchema>;

export const AUTOPILOT_REPLAN_SCOPES = ['interview', 'plan'] as const;
export const autopilotReplanScopeSchema = z.enum(AUTOPILOT_REPLAN_SCOPES);
export type AutopilotReplanScope = z.infer<typeof autopilotReplanScopeSchema>;

const nonBlank = (value: string): boolean => value.trim().length > 0;
const phaseTextSchema = z.string().min(1).max(2000).refine(nonBlank);

export const autopilotRequestSchema = z.strictObject({
  runId: runIdSchema,
  parentSessionId: parentSessionIdSchema,
  projectRoot: absolutePathSchema,
  brief: interviewBriefSchema,
  profile: interviewProfileSchema,
  repoFacts: z.array(interviewFactSchema).min(1).max(20),
});
export type AutopilotRequest = z.infer<typeof autopilotRequestSchema>;

export interface AutopilotReplanFeedback {
  readonly scope: AutopilotReplanScope;
  readonly summary: string;
  readonly evidenceIds: readonly string[];
}

export interface AutopilotInterviewHandoff {
  readonly session: InterviewSession;
  readonly markdown: string;
}

export interface AutopilotPlanHandoff {
  readonly artifact: PlanArtifact;
  readonly markdown: string;
  readonly card: PlanCard;
}

export interface AutopilotInterviewInput {
  readonly request: AutopilotRequest;
  readonly cycle: number;
  readonly previous?: AutopilotInterviewHandoff;
  readonly feedback?: AutopilotReplanFeedback;
  readonly signal: AbortSignal;
}

export interface AutopilotPlanInput {
  readonly request: AutopilotRequest;
  readonly interview: AutopilotInterviewHandoff;
  readonly cycle: number;
  readonly previous?: AutopilotPlanHandoff;
  readonly feedback?: AutopilotReplanFeedback;
  readonly signal: AbortSignal;
}

export interface AutopilotExecutionInput {
  readonly request: AutopilotRequest;
  readonly interview: AutopilotInterviewHandoff;
  readonly plan: AutopilotPlanHandoff;
  readonly cycle: number;
  readonly signal: AbortSignal;
}

export interface AutopilotQaInput {
  readonly request: AutopilotRequest;
  readonly interview: AutopilotInterviewHandoff;
  readonly plan: AutopilotPlanHandoff;
  readonly execution: UltragoalRunResult;
  readonly cycle: number;
  readonly signal: AbortSignal;
}

/**
 * The interview phase owns the parent question loop. It must return a finalized session whose
 * rendered spec is the supplied markdown, exactly as `finalizeInterview` produces it.
 */
export interface AutopilotInterviewPhase {
  run(input: AutopilotInterviewInput): Promise<AutopilotInterviewHandoff>;
}

/**
 * The plan phase owns plan creation and the independent Ralplan review. The returned card must be
 * an execution-authorized card for the supplied plan revision and bytes.
 */
export interface AutopilotPlanPhase {
  run(input: AutopilotPlanInput): Promise<AutopilotPlanHandoff>;
}

/** The execution phase owns goal creation, the Ultragoal loop and strict final gates. */
export interface AutopilotExecutionPhase {
  run(input: AutopilotExecutionInput): Promise<UltragoalRunResult>;
}

/**
 * QA runs after the goal is completed. `passed` and `replan` must cite persisted evidence ids.
 * The autopilot cannot verify those ids because QA evidence is not part of goal completion; T037
 * owns the QA adapter and its evidence checks.
 */
export interface AutopilotQaPhase {
  run(input: AutopilotQaInput): Promise<AutopilotQaVerdict>;
}

export const autopilotQaVerdictSchema = z
  .strictObject({
    status: z.enum(['passed', 'replan', 'failed', 'blocked']),
    goalId: goalIdSchema,
    planRevision: nonNegativeIntSchema,
    planSha256: sha256Schema,
    cardSha256: sha256Schema,
    evidenceIds: z
      .array(evidenceIdSchema)
      .max(64)
      .refine((ids) => new Set(ids).size === ids.length, 'evidence ids must be unique'),
    replanScope: autopilotReplanScopeSchema.optional(),
    summary: phaseTextSchema,
  })
  .superRefine((verdict, context) => {
    if (verdict.status === 'passed' && verdict.evidenceIds.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['evidenceIds'],
        message: 'a passing QA verdict must cite evidence',
      });
    }
    if (verdict.status === 'replan') {
      if (verdict.evidenceIds.length === 0) {
        context.addIssue({
          code: 'custom',
          path: ['evidenceIds'],
          message: 'a replan verdict must cite the evidence that invalidated the plan',
        });
      }
      if (verdict.replanScope === undefined) {
        context.addIssue({
          code: 'custom',
          path: ['replanScope'],
          message: 'a replan verdict must name the phase to re-enter',
        });
      }
    } else if (verdict.replanScope !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['replanScope'],
        message: 'only a replan verdict can name a replan scope',
      });
    }
  });
export type AutopilotQaVerdict = z.infer<typeof autopilotQaVerdictSchema>;

export interface AutopilotPhases {
  readonly interview: AutopilotInterviewPhase;
  readonly plan: AutopilotPlanPhase;
  readonly execute: AutopilotExecutionPhase;
  readonly qa: AutopilotQaPhase;
}

export interface AutopilotOptions {
  readonly request: unknown;
  readonly goalStore: GoalStore;
  readonly phases: AutopilotPhases;
  /** Number of QA replans allowed before the run stops blocked; default 2, maximum 5. */
  readonly maxReplans?: number;
}

export const autopilotConfigSchema = z.strictObject({
  maxReplans: z.int().min(0).max(5),
});

export type AutopilotRunStatus = 'completed' | 'blocked' | 'failed';

export interface AutopilotPhaseRecord {
  readonly phase: AutopilotPhase;
  readonly cycle: number;
}

export interface AutopilotRunResult {
  readonly request: AutopilotRequest;
  readonly status: AutopilotRunStatus;
  readonly cycles: number;
  readonly replans: number;
  readonly phases: readonly AutopilotPhaseRecord[];
  readonly interview?: AutopilotInterviewHandoff;
  readonly plan?: AutopilotPlanHandoff;
  readonly execution?: UltragoalRunResult;
  readonly qa?: AutopilotQaVerdict;
  readonly blockers: readonly string[];
}

export const autopilotInterviewHandoffSchema = z.strictObject({
  session: interviewSessionSchema,
  markdown: z.string().max(2_000_000),
});

export const autopilotPlanHandoffSchema = z.strictObject({
  artifact: planArtifactSchema,
  markdown: z.string().max(2_000_000),
  card: planCardSchema,
});
