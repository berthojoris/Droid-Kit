import { describe, expect, it } from 'vitest';

import {
  MCP_PACKAGE_VERSION,
  DK_MCP_TOOLS,
  handleMcpToolRequest,
} from '../src/index.js';

const ROOT = process.platform === 'win32' ? 'C:\\repo\\project' : '/repo/project';

describe('mcp package', () => {
  it('exposes the workspace version and narrow read-only tools', () => {
    expect(MCP_PACKAGE_VERSION).toBe('0.0.0');
    expect(DK_MCP_TOOLS).toEqual([
      'omd_list_runs',
      'omd_get_run_status',
      'omd_get_state_file',
    ]);
  });

  it('stays disabled by default and rejects traversal and unsupported schema versions', () => {
    expect(
      handleMcpToolRequest(
        { enabled: false, projectRoot: ROOT, readOnly: true },
        { tool: 'omd_list_runs', projectRoot: ROOT },
      ).code,
    ).toBe('mcp-disabled');

    expect(
      handleMcpToolRequest(
        { enabled: true, projectRoot: ROOT, readOnly: true },
        {
          tool: 'omd_get_state_file',
          projectRoot: ROOT,
          relativePath: '.dk/../secret.env',
          expectedSchemaVersion: 1,
        },
      ).code,
    ).toBe('path-escape');

    expect(
      handleMcpToolRequest(
        { enabled: true, projectRoot: ROOT, readOnly: true },
        {
          tool: 'omd_get_state_file',
          projectRoot: ROOT,
          relativePath: '.dk/runs/r1/snapshot.json',
          expectedSchemaVersion: 99,
        },
      ).code,
    ).toBe('unsupported-version');

    expect(
      handleMcpToolRequest(
        { enabled: true, projectRoot: ROOT, readOnly: true },
        {
          tool: 'omd_get_state_file',
          projectRoot: ROOT,
          relativePath: '.dk/runs/r1/snapshot.json',
          expectedSchemaVersion: 1,
        },
      ).ok,
    ).toBe(true);
  });
});
