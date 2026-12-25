import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseInstalledPlugin, parseModelCatalog } from '../src/doctor.js';
import { run } from '../src/index.js';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const roots: string[] = [];

const invoke = async (argv: readonly string[]) => {
  let out = '';
  let err = '';
  const code = await run(argv, { writeOut: (t) => (out += t), writeErr: (t) => (err += t) });
  return { code, out, err };
};

const project = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'dk-monitor-'));
  roots.push(root);
  return root;
};

const writeRun = async (root: string, status: string): Promise<void> => {
  const directory = path.join(root, '.dk', 'runs', RUN_ID);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, 'snapshot.json'),
    JSON.stringify({
      schemaVersion: 1,
      runId: RUN_ID,
      revision: 1,
      lastEventHash: 'a'.repeat(64),
      generatedAt: '2026-01-01T00:00:00.000Z',
      run: { id: RUN_ID, status, planRevision: 0 },
      tasks: [],
      evidenceIds: [],
      agentIds: [],
    }),
  );
};

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('hud and supervision', () => {
  it('reports idle only when no run is recorded', async () => {
    const result = await invoke(['hud', '--project', await project(), '--json']);
    expect(JSON.parse(result.out)).toMatchObject({
      runCount: 0,
      state: { status: 'idle', freshness: 'unknown' },
    });
  });

  it('shows the recorded run and flags a stale heartbeat', async () => {
    const root = await project();
    await writeRun(root, 'executing');
    const hud = await invoke(['hud', '--project', root, '--json']);
    expect(JSON.parse(hud.out)).toMatchObject({
      state: { runId: RUN_ID, status: 'active', phase: 'executing', freshness: 'stale' },
    });
    const scan = await invoke(['supervision', '--project', root, '--json']);
    expect(JSON.parse(scan.out)).toMatchObject({
      runCount: 1,
      findings: [{ code: 'stale-heartbeat' }],
    });
  });

  it('surfaces unreadable state', async () => {
    const root = await project();
    await mkdir(path.join(root, '.dk', 'runs', RUN_ID), { recursive: true });
    const scan = await invoke(['supervision', '--project', root, '--json']);
    expect(JSON.parse(scan.out)).toMatchObject({ findings: [{ code: 'unknown-state' }] });
  });
});

describe('doctor', () => {
  it('is not ready when droid cannot be started', async () => {
    const result = await invoke([
      'doctor',
      '--project',
      await project(),
      '--droid',
      'dk-missing-droid',
      '--json',
    ]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out)).toMatchObject({
      status: 'not-ready',
      installedReady: false,
      runtimeReady: false,
    });
  });

  it('parses the model catalog and the installed plugin row', () => {
    expect(
      parseModelCatalog('x\nAvailable Models:\n  auto     Auto Model\n  gpt-6.1-sol  Sol\n\nEnd'),
    ).toEqual(['auto', 'gpt-6.1-sol']);
    const table = 'PLUGIN STATUS SOURCE VERSION\ndroidkit@dk  Enabled  project  abc123\n';
    expect(parseInstalledPlugin(table)).toEqual({ scope: 'project', version: 'abc123' });
    expect(parseInstalledPlugin(table.replace('Enabled', 'disabled'))).toBeUndefined();
  });
});

describe('host tools', () => {
  it('does not call a channel ready while its variable is unset', async () => {
    const result = await invoke([
      'notifications',
      '--enabled',
      '--secret-env',
      'DK_TEST_UNSET_WEBHOOK',
      '--json',
    ]);
    expect(result.code).toBe(3);
    expect(JSON.parse(result.out)).toMatchObject({ status: 'missing-env-value', sent: false });
  });

  it('says that advisor execution is not implemented', async () => {
    const result = await invoke(['ask', '--provider', 'custom', '--json']);
    expect(result.code).toBe(3);
    expect(JSON.parse(result.out)).toMatchObject({ executed: false });
    expect(result.out).toContain('not implemented');
  });

  it('runs a sparkshell command and returns its exit code', async () => {
    const result = await invoke([
      'code-intel',
      'sparkshell',
      '--json',
      '--',
      process.execPath,
      '-e',
      'process.stdout.write("hi"); process.exitCode = 3',
    ]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out)).toMatchObject({ stdout: 'hi', exitCode: 3 });
  });

  it('prints help', async () => {
    expect(await invoke(['--help'])).toMatchObject({ code: 0 });
  });
});
