import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import { assertPathInside, realPathInside, runIdSchema, snapshotSchema } from '@droidkit/core';

export const MCP_PACKAGE_VERSION = '0.0.0' as const;

export const MCP_STATE_FILE_LIMIT_BYTES = 262_144;

export interface McpConfig {
  readonly enabled: boolean;
  readonly projectRoot: string;
  readonly readOnly: true;
}

export type McpResponseCode =
  | 'ok'
  | 'mcp-disabled'
  | 'invalid-request'
  | 'path-escape'
  | 'unsupported-version'
  | 'not-found'
  | 'state-invalid';

export interface McpToolResponse {
  readonly ok: boolean;
  readonly code: McpResponseCode;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

const projectRootProperty = {
  type: 'string',
  description: 'Absolute project root; defaults to the root the server was started with.',
} as const;

export const DK_MCP_TOOL_DEFINITIONS = [
  {
    name: 'dk_list_runs',
    description: 'List DroidKit run ids recorded under .dk/runs with their status.',
    inputSchema: {
      type: 'object',
      properties: { projectRoot: projectRootProperty },
      additionalProperties: false,
    },
  },
  {
    name: 'dk_get_run_status',
    description: 'Read the status and task counts of one DroidKit run.',
    inputSchema: {
      type: 'object',
      properties: { projectRoot: projectRootProperty, runId: { type: 'string', format: 'uuid' } },
      required: ['runId'],
      additionalProperties: false,
    },
  },
  {
    name: 'dk_get_state_file',
    description: 'Read one JSON or Markdown state file below .dk (256 KiB limit).',
    inputSchema: {
      type: 'object',
      properties: {
        projectRoot: projectRootProperty,
        relativePath: { type: 'string', description: 'Path beginning with .dk/' },
        expectedSchemaVersion: { type: 'integer', const: 1 },
      },
      required: ['relativePath', 'expectedSchemaVersion'],
      additionalProperties: false,
    },
  },
] as const;

export const DK_MCP_TOOLS = DK_MCP_TOOL_DEFINITIONS.map((tool) => tool.name);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const failure = (code: Exclude<McpResponseCode, 'ok'>, message: string): McpToolResponse => ({
  ok: false,
  code,
  message,
});

type StateRead =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly response: McpToolResponse };

const readState = async (projectRoot: string, relativePath: string): Promise<StateRead> => {
  const target = path.join(projectRoot, relativePath);
  let info;
  try {
    info = await lstat(target);
  } catch {
    return { ok: false, response: failure('not-found', `${relativePath} does not exist`) };
  }
  if (!info.isFile() || info.size > MCP_STATE_FILE_LIMIT_BYTES) {
    return {
      ok: false,
      response: failure('state-invalid', `${relativePath} is not a regular file within the limit`),
    };
  }
  try {
    return { ok: true, text: await readFile(await realPathInside(projectRoot, target), 'utf8') };
  } catch {
    return {
      ok: false,
      response: failure('path-escape', `${relativePath} resolves outside the project`),
    };
  }
};

const runStatus = async (projectRoot: string, runId: string): Promise<McpToolResponse> => {
  const read = await readState(projectRoot, `.dk/runs/${runId}/snapshot.json`);
  if (!read.ok) return read.response;
  let raw: unknown;
  try {
    raw = JSON.parse(read.text) as unknown;
  } catch {
    return failure('state-invalid', 'run snapshot is not JSON');
  }
  const snapshot = snapshotSchema.safeParse(raw);
  if (!snapshot.success || snapshot.data.runId !== runId) {
    return failure('state-invalid', 'run snapshot is invalid');
  }
  const tasks: Record<string, number> = {};
  for (const task of snapshot.data.tasks) tasks[task.status] = (tasks[task.status] ?? 0) + 1;
  return {
    ok: true,
    code: 'ok',
    message: `run ${runId}`,
    data: {
      runId,
      status: snapshot.data.run?.status ?? 'created',
      revision: snapshot.data.revision,
      generatedAt: snapshot.data.generatedAt,
      tasks,
    },
  };
};

const listRuns = async (projectRoot: string): Promise<McpToolResponse> => {
  let names: string[];
  try {
    names = await readdir(path.join(projectRoot, '.dk', 'runs'));
  } catch {
    names = [];
  }
  const runs: Record<string, unknown>[] = [];
  for (const runId of names.filter((name) => runIdSchema.safeParse(name).success).sort()) {
    const response = await runStatus(projectRoot, runId);
    runs.push({ runId, status: response.ok ? response.data?.['status'] : response.code });
  }
  return { ok: true, code: 'ok', message: `${String(runs.length)} run(s)`, data: { runs } };
};

/**
 * Dispatches narrow, read-only local MCP requests. Disabled by default; rejects path traversal,
 * links that leave the project and unsupported schema versions.
 */
export const handleMcpToolRequest = async (
  config: McpConfig,
  rawRequest: unknown,
): Promise<McpToolResponse> => {
  if (!config.enabled) {
    return failure(
      'mcp-disabled',
      'DroidKit MCP bridge is disabled by default; enable explicitly in config',
    );
  }
  if (!isRecord(rawRequest)) return failure('invalid-request', 'request must be a JSON object');
  const { tool, projectRoot } = rawRequest;
  if (typeof tool !== 'string' || typeof projectRoot !== 'string' || projectRoot.length === 0) {
    return failure('invalid-request', 'tool and projectRoot are required');
  }
  try {
    assertPathInside(config.projectRoot, projectRoot);
  } catch {
    return failure('path-escape', 'requested projectRoot escapes configured MCP root');
  }

  switch (tool) {
    case 'dk_list_runs':
      return listRuns(projectRoot);
    case 'dk_get_run_status': {
      const runId = runIdSchema.safeParse(rawRequest['runId']);
      if (!runId.success) return failure('invalid-request', 'runId must be a valid UUID');
      return runStatus(projectRoot, runId.data);
    }
    case 'dk_get_state_file': {
      if (rawRequest['expectedSchemaVersion'] !== 1) {
        return failure('unsupported-version', 'expectedSchemaVersion must be 1');
      }
      const { relativePath } = rawRequest;
      if (
        typeof relativePath !== 'string' ||
        relativePath.length === 0 ||
        relativePath.length > 260
      ) {
        return failure('invalid-request', 'invalid relativePath');
      }
      const normalized = relativePath.replaceAll('\\', '/');
      if (
        normalized.includes('\0') ||
        normalized.split('/').includes('..') ||
        !normalized.startsWith('.dk/')
      ) {
        return failure(
          'path-escape',
          'relativePath must stay inside .dk/ without traversal segments',
        );
      }
      if (!/\.(?:json|jsonl|md)$/.test(normalized)) {
        return failure('invalid-request', 'only .json, .jsonl and .md state files can be read');
      }
      const read = await readState(projectRoot, normalized);
      if (!read.ok) return read.response;
      return {
        ok: true,
        code: 'ok',
        message: normalized,
        data: { relativePath: normalized, content: read.text },
      };
    }
    default:
      return failure('invalid-request', `unsupported MCP tool "${tool}"`);
  }
};

export const DK_OUTPUT_STYLE_NAMES = ['dk-evidence', 'dk-concise'] as const;
export type DkOutputStyleName = (typeof DK_OUTPUT_STYLE_NAMES)[number];
