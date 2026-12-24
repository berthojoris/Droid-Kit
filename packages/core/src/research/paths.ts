import { z } from 'zod';
import path from 'node:path';

import { assertPathInside, isAbsoluteHostPath } from '../platform/paths.js';

import { ResearchError } from './errors.js';

export interface ResearchArtifacts {
  readonly directory: string;
  readonly recordPath: string;
  readonly markdownPath: string;
}

const researchIdSchema = z.uuid();

/**
 * Research artifacts live only under `<projectRoot>/.omd/research/<researchId>/`. The UUID has
 * no path separators; the lexical containment check is a second fence.
 */
export const researchArtifacts = (projectRoot: string, researchId: string): ResearchArtifacts => {
  if (!isAbsoluteHostPath(projectRoot)) {
    throw new ResearchError('invalid-input', 'projectRoot must be an absolute path');
  }
  const parsedId = researchIdSchema.safeParse(researchId);
  if (!parsedId.success) {
    throw new ResearchError('invalid-input', 'research id must be a UUID');
  }
  const root = path.normalize(projectRoot);
  const directory = path.join(root, '.omd', 'research', parsedId.data);
  const recordPath = path.join(directory, 'research.json');
  const markdownPath = path.join(directory, 'research.md');
  assertPathInside(root, directory);
  assertPathInside(root, recordPath);
  assertPathInside(root, markdownPath);
  return { directory, recordPath, markdownPath };
};
