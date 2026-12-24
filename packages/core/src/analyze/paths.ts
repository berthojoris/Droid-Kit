import path from 'node:path';

import { assertPathInside, isAbsoluteHostPath } from '../platform/paths.js';

import { AnalysisError } from './errors.js';
import { analysisIdSchema } from './types.js';

export interface AnalysisArtifacts {
  readonly directory: string;
  readonly recordPath: string;
  readonly markdownPath: string;
}

/**
 * Analysis artifacts live only under `<projectRoot>/.omd/analysis/<analysisId>/`. The UUID has
 * no path separators; the lexical containment check is a second fence.
 */
export const analysisArtifacts = (projectRoot: string, analysisId: string): AnalysisArtifacts => {
  if (!isAbsoluteHostPath(projectRoot)) {
    throw new AnalysisError('invalid-input', 'projectRoot must be an absolute path');
  }
  const parsedId = analysisIdSchema.safeParse(analysisId);
  if (!parsedId.success) {
    throw new AnalysisError('invalid-input', 'analysis id must be a UUID');
  }
  const root = path.normalize(projectRoot);
  const directory = path.join(root, '.omd', 'analysis', parsedId.data);
  const recordPath = path.join(directory, 'analysis.json');
  const markdownPath = path.join(directory, 'report.md');
  assertPathInside(root, directory);
  assertPathInside(root, recordPath);
  assertPathInside(root, markdownPath);
  return { directory, recordPath, markdownPath };
};
