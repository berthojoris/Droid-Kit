import {
  VISUAL_MAX_ITERATIONS,
  visualDiffMeasurementSchema,
  visualEvaluationResultSchema,
  visualReferenceConsentSchema,
  visualSemanticCheckSchema,
  visualThresholdContractSchema,
  type VisualDiffMeasurement,
  type VisualEvaluationResult,
  type VisualReferenceConsent,
  type VisualSemanticCheck,
  type VisualThresholdContract,
} from './types.js';

export interface VisualEvaluationInput {
  readonly reference: VisualReferenceConsent;
  readonly threshold: VisualThresholdContract;
  readonly iteration: number;
  readonly measurement?: VisualDiffMeasurement;
  readonly semanticChecks: readonly VisualSemanticCheck[];
  readonly evaluatedAt: string;
}

/**
 * Evaluates a Visual Ralph iteration strictly: unconsented references, viewport mismatches,
 * uncalibrated noise, pixel threshold overruns and failed semantic/accessibility checks all block
 * or fail. Screenshot similarity alone never yields a pass when semantic checks are required.
 */
export const evaluateVisualIteration = (input: VisualEvaluationInput): VisualEvaluationResult => {
  const reference = visualReferenceConsentSchema.parse(input.reference);
  const threshold = visualThresholdContractSchema.parse(input.threshold);
  const semanticChecks = input.semanticChecks.map((check) =>
    visualSemanticCheckSchema.parse(check),
  );
  const reasons: string[] = [];

  if (!Number.isInteger(input.iteration) || input.iteration < 1) {
    throw new Error('visual iteration must be a positive integer');
  }
  if (input.iteration > VISUAL_MAX_ITERATIONS) {
    return visualEvaluationResultSchema.parse({
      referenceId: reference.referenceId,
      iteration: VISUAL_MAX_ITERATIONS,
      verdict: 'blocked',
      reasons: [`iteration cap exceeded (max ${String(VISUAL_MAX_ITERATIONS)})`],
      semanticChecks,
      evaluatedAt: input.evaluatedAt,
    });
  }

  if (
    !reference.approved ||
    reference.approvedBy === undefined ||
    reference.approvedAt === undefined
  ) {
    reasons.push('reference is not approved with owner consent metadata');
    return visualEvaluationResultSchema.parse({
      referenceId: reference.referenceId,
      iteration: input.iteration,
      verdict: 'blocked',
      reasons,
      semanticChecks,
      evaluatedAt: input.evaluatedAt,
    });
  }

  if (threshold.calibrationMaxNoise > threshold.maxPixelDiffRatio) {
    reasons.push('calibration noise exceeds maxPixelDiffRatio threshold');
    return visualEvaluationResultSchema.parse({
      referenceId: reference.referenceId,
      iteration: input.iteration,
      verdict: 'blocked',
      reasons,
      semanticChecks,
      evaluatedAt: input.evaluatedAt,
    });
  }

  if (input.measurement === undefined) {
    reasons.push('visual measurement is missing');
    return visualEvaluationResultSchema.parse({
      referenceId: reference.referenceId,
      iteration: input.iteration,
      verdict: 'blocked',
      reasons,
      semanticChecks,
      evaluatedAt: input.evaluatedAt,
    });
  }

  const measurement = visualDiffMeasurementSchema.parse(input.measurement);

  if (measurement.referenceSha256 !== reference.sha256) {
    reasons.push('measurement reference SHA-256 does not match approved reference');
    return visualEvaluationResultSchema.parse({
      referenceId: reference.referenceId,
      iteration: input.iteration,
      verdict: 'blocked',
      reasons,
      measurement,
      semanticChecks,
      evaluatedAt: input.evaluatedAt,
    });
  }

  if (
    measurement.viewport.width !== reference.viewport.width ||
    measurement.viewport.height !== reference.viewport.height ||
    measurement.viewport.deviceScaleFactor !== reference.viewport.deviceScaleFactor
  ) {
    reasons.push('measurement viewport does not match approved reference viewport');
    return visualEvaluationResultSchema.parse({
      referenceId: reference.referenceId,
      iteration: input.iteration,
      verdict: 'blocked',
      reasons,
      measurement,
      semanticChecks,
      evaluatedAt: input.evaluatedAt,
    });
  }

  if (measurement.mismatchedPixels > measurement.totalPixels) {
    reasons.push('mismatchedPixels exceeds totalPixels');
    return visualEvaluationResultSchema.parse({
      referenceId: reference.referenceId,
      iteration: input.iteration,
      verdict: 'blocked',
      reasons,
      measurement,
      semanticChecks,
      evaluatedAt: input.evaluatedAt,
    });
  }

  const computedRatio = measurement.mismatchedPixels / measurement.totalPixels;
  if (Math.abs(computedRatio - measurement.diffRatio) > 1e-6) {
    reasons.push('diffRatio does not match mismatchedPixels / totalPixels');
    return visualEvaluationResultSchema.parse({
      referenceId: reference.referenceId,
      iteration: input.iteration,
      verdict: 'blocked',
      reasons,
      measurement,
      semanticChecks,
      evaluatedAt: input.evaluatedAt,
    });
  }

  for (const mask of reference.masks) {
    if (
      mask.x + mask.width > reference.viewport.width ||
      mask.y + mask.height > reference.viewport.height
    ) {
      reasons.push(`mask region ${mask.id} extends outside approved viewport`);
      return visualEvaluationResultSchema.parse({
        referenceId: reference.referenceId,
        iteration: input.iteration,
        verdict: 'blocked',
        reasons,
        measurement,
        semanticChecks,
        evaluatedAt: input.evaluatedAt,
      });
    }
  }

  let failed = false;
  if (measurement.diffRatio > threshold.maxPixelDiffRatio) {
    failed = true;
    reasons.push(
      `pixel diff ratio ${measurement.diffRatio.toFixed(4)} exceeds threshold ${threshold.maxPixelDiffRatio.toFixed(4)}`,
    );
  }

  if (threshold.requireSemanticChecks) {
    if (semanticChecks.length === 0) {
      reasons.push('semantic checks are required but none were provided');
      return visualEvaluationResultSchema.parse({
        referenceId: reference.referenceId,
        iteration: input.iteration,
        verdict: 'blocked',
        reasons,
        measurement,
        semanticChecks,
        evaluatedAt: input.evaluatedAt,
      });
    }
    for (const check of semanticChecks) {
      if (!check.passed) {
        failed = true;
        reasons.push(`semantic check failed: ${check.id} (${check.kind})`);
      }
    }
  }

  if (threshold.requireAccessibilityChecks) {
    const a11yChecks = semanticChecks.filter(
      (check) => check.kind === 'keyboard' || check.kind === 'contrast' || check.kind === 'reflow',
    );
    if (a11yChecks.length === 0) {
      reasons.push('accessibility checks (keyboard/contrast/reflow) are required');
      return visualEvaluationResultSchema.parse({
        referenceId: reference.referenceId,
        iteration: input.iteration,
        verdict: 'blocked',
        reasons,
        measurement,
        semanticChecks,
        evaluatedAt: input.evaluatedAt,
      });
    }
  }

  return visualEvaluationResultSchema.parse({
    referenceId: reference.referenceId,
    iteration: input.iteration,
    verdict: failed ? 'fail' : 'pass',
    reasons,
    measurement,
    semanticChecks,
    evaluatedAt: input.evaluatedAt,
  });
};

export const visualRalphSkillMarkdown = (): string => `---
name: dk-visual-ralph
description: Evaluate UI changes against an approved visual reference with reproducible viewport, pixel diff, semantic layout and accessibility checks.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - LS
  - Execute
  - Create
  - Edit
---

# DroidKit Visual Ralph

Use Visual Ralph only after the user approves the reference asset, viewport, dynamic masks and
interaction states. Do not clone proprietary interfaces without explicit permission.

## Contract

1. Record reference consent (owner, source kind, SHA-256, viewport, approver and timestamp).
2. Calibrate the pixel-diff threshold across at least two repeated runs on the same baseline.
3. Justify every masked dynamic region; masks must fit inside the viewport.
4. Capture candidate screenshot, diff artifact and commit SHA.
5. Run semantic layout, interaction and accessibility checks (keyboard, contrast, reflow).
6. Stop at the iteration cap (default max 5) and report \`pass\`, \`fail\` or \`blocked\`.

Pixel similarity alone is never sufficient when semantic or accessibility checks are missing or
failing.

Task: $ARGUMENTS
`;

export const VISUAL_RALPH_COMMAND_MARKDOWN = `---
description: Run approved-reference visual verification with semantic and accessibility checks
---

Load the \`dk-visual-ralph\` skill and evaluate: $ARGUMENTS
`;
