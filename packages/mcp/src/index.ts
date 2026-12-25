import { assertPathInside } from '@droidkit/core';

export const MCP_PACKAGE_VERSION = '0.0.0' as const;

export interface McpConfig {
  readonly enabled: boolean;
  readonly projectRoot: string;
  readonly readOnly: true;
}

export type McpToolRequest =
  | {
      readonly tool: 'omd_list_runs';
      readonly projectRoot: string;
    }
  | {
      readonly tool: 'omd_get_run_status';
      readonly projectRoot: string;
      readonly runId: string;
    }
  | {
      readonly tool: 'omd_get_state_file';
      readonly projectRoot: string;
      readonly relativePath: string;
      readonly expectedSchemaVersion: 1;
    };

export interface McpToolResponse {
  readonly ok: boolean;
  readonly code:
    | 'ok'
    | 'mcp-disabled'
    | 'invalid-request'
    | 'path-escape'
    | 'unsupported-version';
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Validates and dispatches narrow, read-only local MCP requests. Disabled by default; rejects
 * arbitrary shell requests, path traversal and unsupported schema versions.
 */
export const handleMcpToolRequest = (
  rawConfig: McpConfig,
  rawRequest: unknown,
): McpToolResponse => {
  if (
    typeof rawConfig.enabled !== 'boolean' ||
    typeof rawConfig.projectRoot !== 'string' ||
    rawConfig.projectRoot.length === 0
  ) {
    return { ok: false, code: 'invalid-request', message: 'invalid MCP configuration' };
  }
  if (!rawConfig.enabled) {
    return {
      ok: false,
      code: 'mcp-disabled',
      message: 'DroidKit MCP bridge is disabled by default; enable explicitly in config',
    };
  }
  if (!isRecord(rawRequest)) {
    return { ok: false, code: 'invalid-request', message: 'request must be a JSON object' };
  }

  const tool = rawRequest['tool'];
  const projectRoot = rawRequest['projectRoot'];
  if (typeof tool !== 'string' || typeof projectRoot !== 'string' || projectRoot.length === 0) {
    return { ok: false, code: 'invalid-request', message: 'tool and projectRoot are required' };
  }
  if (tool !== 'omd_list_runs' && tool !== 'omd_get_run_status' && tool !== 'omd_get_state_file') {
    return {
      ok: false,
      code: 'invalid-request',
      message: `unsupported MCP tool "${tool}"`,
    };
  }

  try {
    assertPathInside(rawConfig.projectRoot, projectRoot);
  } catch {
    return {
      ok: false,
      code: 'path-escape',
      message: 'requested projectRoot escapes configured MCP root',
    };
  }

  if (tool === 'omd_get_run_status') {
    const runId = rawRequest['runId'];
    if (typeof runId !== 'string' || !UUID_PATTERN.test(runId)) {
      return { ok: false, code: 'invalid-request', message: 'runId must be a valid UUID' };
    }
    return {
      ok: true,
      code: 'ok',
      message: 'validated read-only request for omd_get_run_status',
      data: { tool, runId, readOnly: true },
    };
  }

  if (tool === 'omd_get_state_file') {
    const version = rawRequest['expectedSchemaVersion'];
    if (version !== 1) {
      return {
        ok: false,
        code: 'unsupported-version',
        message: 'expectedSchemaVersion must be 1',
      };
    }
    const relativePath = rawRequest['relativePath'];
    if (typeof relativePath !== 'string' || relativePath.length === 0 || relativePath.length > 260) {
      return { ok: false, code: 'invalid-request', message: 'invalid relativePath' };
    }
    const normalized = relativePath.replaceAll('\\', '/');
    if (
      relativePath.includes('\0') ||
      relativePath.startsWith('/') ||
      relativePath.startsWith('\\') ||
      normalized.split('/').includes('..') ||
      !normalized.startsWith('.dk/')
    ) {
      return {
        ok: false,
        code: 'path-escape',
        message: 'relativePath must stay inside .dk/ without traversal segments',
      };
    }
    return {
      ok: true,
      code: 'ok',
      message: 'state file request validated (read-only)',
      data: { relativePath: normalized, schemaVersion: 1, readOnly: true },
    };
  }

  return {
    ok: true,
    code: 'ok',
    message: 'validated read-only request for omd_list_runs',
    data: { tool, readOnly: true },
  };
};

export const DK_OUTPUT_STYLE_NAMES = ['dk-evidence', 'dk-concise'] as const;
export type OmdOutputStyleName = (typeof DK_OUTPUT_STYLE_NAMES)[number];

export const DK_MCP_TOOLS = [
  'omd_list_runs',
  'omd_get_run_status',
  'omd_get_state_file',
] as const;
