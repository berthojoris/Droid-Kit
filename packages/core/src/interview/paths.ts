import path from 'node:path';

import { z } from 'zod';

import { assertPathInside, isAbsoluteHostPath } from '../platform/paths.js';

import { InterviewError } from './errors.js';

export interface InterviewArtifacts {
  readonly directory: string;
  readonly sessionPath: string;
  readonly specPath: string;
}

const interviewIdSchema = z.uuid();

/**
 * Interview artifacts live only under `<projectRoot>/.omd/interviews/<uuid>/`. The UUID is parsed
 * before it becomes a path segment, so a persisted or user-supplied id cannot traverse.
 */
export const interviewArtifacts = (
  projectRoot: string,
  interviewId: string,
): InterviewArtifacts => {
  if (!isAbsoluteHostPath(projectRoot)) {
    throw new InterviewError('invalid-input', 'projectRoot must be an absolute path');
  }
  const parsedId = interviewIdSchema.safeParse(interviewId);
  if (!parsedId.success) {
    throw new InterviewError('invalid-input', 'interview id must be a UUID');
  }
  const root = path.normalize(projectRoot);
  const directory = path.join(root, '.omd', 'interviews', parsedId.data);
  const sessionPath = path.join(directory, 'session.json');
  const specPath = path.join(directory, 'spec.md');
  assertPathInside(root, directory);
  assertPathInside(root, sessionPath);
  assertPathInside(root, specPath);
  return { directory, sessionPath, specPath };
};
