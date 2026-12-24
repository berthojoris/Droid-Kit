import {
  PortError,
  integrationWorkspaceSchema,
  integrationWorkspaceSpecSchema,
  type GitPort,
  type IntegrationWorkspace,
  type IntegrationWorkspacePort,
  type IntegrationWorkspaceSpec,
} from '../ports/index.js';

interface WorkspaceState {
  readonly spec: IntegrationWorkspaceSpec;
}

/** In-memory integration checkout backed by FakeGit; no filesystem parent is required. */
export class FakeIntegrationWorkspace implements IntegrationWorkspacePort {
  private readonly git: GitPort;
  private readonly workspaces = new Map<string, WorkspaceState>();

  constructor(git: GitPort) {
    this.git = git;
  }

  async ensure(raw: IntegrationWorkspaceSpec, signal: AbortSignal): Promise<IntegrationWorkspace> {
    if (signal.aborted) throw new PortError('aborted', 'integration workspace was cancelled');
    const parsed = integrationWorkspaceSpecSchema.safeParse(raw);
    if (!parsed.success) throw new PortError('invalid-input', 'workspace spec is invalid');
    const spec = parsed.data;
    const existing = this.workspaces.get(spec.path);
    if (existing !== undefined) {
      if (existing.spec.base !== spec.base || existing.spec.runId !== spec.runId) {
        throw new PortError('git-conflict', 'integration workspace base or run changed');
      }
      const status = await this.git.status(spec.path);
      return integrationWorkspaceSchema.parse({ ...spec, head: status.head });
    }
    const created = await this.git.createWorktree({
      path: spec.path,
      branch: spec.branch,
      base: spec.base,
    });
    this.workspaces.set(spec.path, { spec });
    return integrationWorkspaceSchema.parse({ ...spec, head: created.head });
  }

  async close(workspace: IntegrationWorkspace, force: boolean): Promise<void> {
    const parsed = integrationWorkspaceSchema.safeParse(workspace);
    if (!parsed.success) throw new PortError('invalid-input', 'workspace is invalid');
    if (!this.workspaces.has(parsed.data.path)) {
      throw new PortError('git-conflict', 'workspace is not registered');
    }
    await this.git.removeWorktree(parsed.data.path, force);
    this.workspaces.delete(parsed.data.path);
  }
}
