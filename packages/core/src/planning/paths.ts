import path from 'node:path';

import { planIdSchema } from '../domain/index.js';
import { assertPathInside, isAbsoluteHostPath } from '../platform/paths.js';

import { PlanError } from './errors.js';

export interface PlanArtifacts {
  readonly directory: string;
  readonly recordPath: string;
  readonly markdownPath: string;
}

/**
 * Plan artifacts live only under `<projectRoot>/.dk/plans/<planId>/`. The opaque plan id has
 * no path separators or dots; the lexical containment check is a second fence.
 */
export const planArtifacts = (projectRoot: string, planId: string): PlanArtifacts => {
  if (!isAbsoluteHostPath(projectRoot)) {
    throw new PlanError('invalid-input', 'projectRoot must be an absolute path');
  }
  const parsedId = planIdSchema.safeParse(planId);
  if (!parsedId.success) {
    throw new PlanError('invalid-input', 'plan id must be an opaque DroidKit id');
  }
  const root = path.normalize(projectRoot);
  const directory = path.join(root, '.dk', 'plans', parsedId.data);
  const recordPath = path.join(directory, 'plan.json');
  const markdownPath = path.join(directory, 'plan.md');
  assertPathInside(root, directory);
  assertPathInside(root, recordPath);
  assertPathInside(root, markdownPath);
  return { directory, recordPath, markdownPath };
};
