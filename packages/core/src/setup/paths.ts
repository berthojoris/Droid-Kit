import path from 'node:path';

import { assertPathInside, isAbsoluteHostPath } from '../platform/paths.js';

import { SetupError, type SetupPaths, type SetupScope } from './types.js';

export interface SetupPathRequest {
  readonly scope: SetupScope;
  readonly projectRoot: string;
  readonly homeDir: string;
}

const requireRoot = (value: string, role: string): string => {
  if (!isAbsoluteHostPath(value)) {
    throw new SetupError('invalid-input', `${role} must be an absolute path`);
  }
  return path.normalize(value);
};

/**
 * Project scope writes beside the checkout's AGENTS.md; user scope writes the personal
 * instruction and OMD settings locations Droid already searches. No other paths are accepted.
 */
export const resolveSetupPaths = (request: SetupPathRequest): SetupPaths => {
  const projectRoot = requireRoot(request.projectRoot, 'projectRoot');
  const homeDir = requireRoot(request.homeDir, 'homeDir');
  const root = request.scope === 'project' ? projectRoot : homeDir;
  const paths =
    request.scope === 'project'
      ? {
          agentsPath: path.join(projectRoot, 'AGENTS.md'),
          settingsPath: path.join(projectRoot, '.omd', 'settings.json'),
          manifestPath: path.join(projectRoot, '.omd', 'install.json'),
          backupsDir: path.join(projectRoot, '.omd', 'backups'),
        }
      : {
          agentsPath: path.join(homeDir, '.factory', 'AGENTS.md'),
          settingsPath: path.join(homeDir, '.omd', 'settings.json'),
          manifestPath: path.join(homeDir, '.omd', 'install.json'),
          backupsDir: path.join(homeDir, '.omd', 'backups'),
        };

  assertPathInside(root, paths.agentsPath);
  assertPathInside(root, paths.settingsPath);
  assertPathInside(root, paths.manifestPath);
  assertPathInside(root, paths.backupsDir);
  return { scope: request.scope, root, ...paths };
};
