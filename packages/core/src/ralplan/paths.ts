import path from 'node:path';

import { planIdSchema, positiveIntSchema } from '../domain/index.js';
import { assertPathInside, isAbsoluteHostPath } from '../platform/paths.js';

import { RalplanError } from './errors.js';

export interface RalplanArtifacts {
  readonly directory: string;
  readonly sessionPath: string;
  readonly iterationsDirectory: string;
}

export interface RalplanIterationArtifacts {
  readonly directory: string;
  readonly planRecordPath: string;
  readonly planMarkdownPath: string;
  readonly architectPath: string;
  readonly criticPath: string;
  readonly userDraftPath: string;
  readonly userFinalPath: string;
}

const iterationName = (iteration: number): string => String(iteration).padStart(3, '0');

const parsePlanId = (planId: string): string => {
  const parsed = planIdSchema.safeParse(planId);
  if (!parsed.success) {
    throw new RalplanError('invalid-input', 'plan id must be an opaque DroidKit id');
  }
  return parsed.data;
};

const parseIteration = (iteration: number): number => {
  const parsed = positiveIntSchema.safeParse(iteration);
  if (!parsed.success || parsed.data > 999) {
    throw new RalplanError('invalid-input', 'iteration must be a positive integer below 1000');
  }
  return parsed.data;
};

export const ralplanArtifacts = (projectRoot: string, planId: string): RalplanArtifacts => {
  if (!isAbsoluteHostPath(projectRoot)) {
    throw new RalplanError('invalid-input', 'projectRoot must be an absolute path');
  }
  const root = path.normalize(projectRoot);
  const directory = path.join(root, '.dk', 'plans', parsePlanId(planId), 'ralplan');
  const artifacts = {
    directory,
    sessionPath: path.join(directory, 'session.json'),
    iterationsDirectory: path.join(directory, 'iterations'),
  };
  assertPathInside(root, directory);
  assertPathInside(root, artifacts.sessionPath);
  assertPathInside(root, artifacts.iterationsDirectory);
  return artifacts;
};

export const ralplanIterationArtifacts = (
  projectRoot: string,
  planId: string,
  iteration: number,
): RalplanIterationArtifacts => {
  const root = path.normalize(projectRoot);
  const base = ralplanArtifacts(root, planId);
  const directory = path.join(base.iterationsDirectory, iterationName(parseIteration(iteration)));
  const artifacts = {
    directory,
    planRecordPath: path.join(directory, 'plan.json'),
    planMarkdownPath: path.join(directory, 'plan.md'),
    architectPath: path.join(directory, 'architect.json'),
    criticPath: path.join(directory, 'critic.json'),
    userDraftPath: path.join(directory, 'user-draft.json'),
    userFinalPath: path.join(directory, 'user-final.json'),
  };
  assertPathInside(root, directory);
  assertPathInside(root, artifacts.planRecordPath);
  assertPathInside(root, artifacts.planMarkdownPath);
  assertPathInside(root, artifacts.architectPath);
  assertPathInside(root, artifacts.criticPath);
  assertPathInside(root, artifacts.userDraftPath);
  assertPathInside(root, artifacts.userFinalPath);
  return artifacts;
};

export const ralplanReceiptPath = (
  artifacts: RalplanIterationArtifacts,
  role: 'user-draft' | 'architect' | 'critic' | 'user-final',
): string => {
  switch (role) {
    case 'user-draft':
      return artifacts.userDraftPath;
    case 'architect':
      return artifacts.architectPath;
    case 'critic':
      return artifacts.criticPath;
    case 'user-final':
      return artifacts.userFinalPath;
  }
};
