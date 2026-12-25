import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { DK_MCP_TOOLS, MCP_PACKAGE_VERSION, handleMcpToolRequest } from '../src/index.js';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const roots: string[] = [];

const project = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'dk-mcp-'));
  roots.push(root);
  const run = path.join(root, '.dk', 'runs', RUN_ID);
  await mkdir(run, { recursive: true });
  await writeFile(
    path.join(run, 'snapshot.json'),
    JSON.stringify({
      schemaVersion: 1,
      runId: RUN_ID,
      revision: 1,
      lastEventHash: 'a'.repeat(64),
      generatedAt: '2026-12-25T00:00:00.000Z',
      run: { id: RUN_ID, status: 'executing', planRevision: 0 },
      tasks: [],
      evidenceIds: [],
      agentIds: [],
    }),
  );
  return root;
};

const call = (root: string, request: Record<string, unknown>, enabled = true) =>
  handleMcpToolRequest(
    { enabled, projectRoot: root, readOnly: true },
    { projectRoot: root, ...request },
  );

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('mcp package', () => {
  it('exposes the workspace version and narrow read-only tools', () => {
    expect(MCP_PACKAGE_VERSION).toBe('0.0.0');
    expect(DK_MCP_TOOLS).toEqual(['dk_list_runs', 'dk_get_run_status', 'dk_get_state_file']);
  });

  it('returns recorded state instead of an acknowledgement', async () => {
    const root = await project();
    expect((await call(root, { tool: 'dk_list_runs' })).data).toEqual({
      runs: [{ runId: RUN_ID, status: 'executing' }],
    });
    expect((await call(root, { tool: 'dk_get_run_status', runId: RUN_ID })).data).toMatchObject({
      status: 'executing',
      revision: 1,
    });
    const file = await call(root, {
      tool: 'dk_get_state_file',
      relativePath: `.dk/runs/${RUN_ID}/snapshot.json`,
      expectedSchemaVersion: 1,
    });
    expect(file.data?.['content']).toContain(RUN_ID);
  });

  it('reports missing state and rejects disabled, traversal and version mismatches', async () => {
    const root = await project();
    const get = (relativePath: string, expectedSchemaVersion = 1) =>
      call(root, { tool: 'dk_get_state_file', relativePath, expectedSchemaVersion });
    expect((await call(root, { tool: 'dk_list_runs' }, false)).code).toBe('mcp-disabled');
    expect((await get('.dk/runs/none.json')).code).toBe('not-found');
    expect((await get('.dk/../secret.json')).code).toBe('path-escape');
    expect((await get(`.dk/runs/${RUN_ID}/snapshot.json`, 99)).code).toBe('unsupported-version');
  });
});
