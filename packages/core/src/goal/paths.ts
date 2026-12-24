import path from 'node:path';

import { assertPathInside, isAbsoluteHostPath } from '../platform/paths.js';

import { GoalError } from './errors.js';
import { goalIdSchema } from './types.js';

export interface GoalArtifacts {
  readonly directory: string;
  readonly recordPath: string;
  readonly ledgerPath: string;
  readonly revisionsDirectory: string;
  readonly revisionPath: (revision: number) => string;
}

const revisionName = (revision: number): string => {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new RangeError('goal revision must be a positive integer');
  }
  return String(revision).padStart(6, '0');
};

export const goalArtifacts = (projectRoot: string, goalId: string): GoalArtifacts => {
  if (!isAbsoluteHostPath(projectRoot)) {
    throw new GoalError('invalid-input', 'projectRoot must be an absolute path');
  }
  const parsed = goalIdSchema.safeParse(goalId);
  if (!parsed.success) throw new GoalError('invalid-input', 'goal id is not valid');
  const root = path.normalize(projectRoot);
  const directory = path.join(root, '.omd', 'goals', parsed.data);
  const revisionsDirectory = path.join(directory, 'revisions');
  const recordPath = path.join(directory, 'goal.json');
  const ledgerPath = path.join(directory, 'ledger.jsonl');
  assertPathInside(root, directory);
  assertPathInside(root, recordPath);
  assertPathInside(root, ledgerPath);
  assertPathInside(root, revisionsDirectory);
  return {
    directory,
    recordPath,
    ledgerPath,
    revisionsDirectory,
    revisionPath: (revision: number): string => {
      const target = path.join(revisionsDirectory, revisionName(revision), 'goal.json');
      assertPathInside(root, target);
      return target;
    },
  };
};
