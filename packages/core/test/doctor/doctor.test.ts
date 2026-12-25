import path from 'node:path';
import { tmpdir } from 'node:os';

import { describe, expect, it } from 'vitest';

import { runDoctor } from '../../src/doctor/index.js';

const NOW = new Date('2026-12-24T11:00:00.000Z');

const baseInput = () => ({
  expectedScope: 'project' as const,
  cli: { available: true, version: '1.41.0' },
  engine: { available: true, backend: 'sdk' as const, version: '0.12.0' },
  auth: { mode: 'skip' as const, status: 'skipped' as const },
  models: {
    available: true,
    requested: 'gpt-6.1-sol',
    discovered: ['gpt-6.1-sol', 'gpt-6-sol'],
  },
  worktree: { available: true },
  hooks: { registered: 9, malformed: 0 },
  plugin: {
    manifestValid: true,
    installedScope: 'project' as const,
    version: '0.0.0',
  },
  settings: {
    valid: true,
    path: path.join(tmpdir(), 'dk-doctor-settings.json'),
  },
  state: { writable: true },
});

describe('doctor readiness report', () => {
  it('reports static readiness without claiming a live runtime', () => {
    const report = runDoctor(baseInput(), NOW);
    expect(report.status).toBe('ready');
    expect(report.installedReady).toBe(true);
    expect(report.runtimeReady).toBe(false);
    expect(report.productionReady).toBe(false);
    expect(report.authSmoke).toBe('skipped');
    expect(report.generatedAt).toBe('2026-12-24T11:00:00.000Z');
    expect(report.checks).toHaveLength(9);
    expect(report.issues).toEqual([]);
  });

  it('turns a simulated auth failure into not-ready instead of a false green', () => {
    const report = runDoctor(
      {
        ...baseInput(),
        auth: { mode: 'live', status: 'fail', message: 'AuthenticationError' },
      },
      NOW,
    );
    expect(report.status).toBe('not-ready');
    expect(report.installedReady).toBe(true);
    expect(report.runtimeReady).toBe(false);
    expect(report.authSmoke).toBe('fail');
    expect(report.issues).toContain('auth: live SDK smoke failed: AuthenticationError');
    expect(report.checks.find((check) => check.id === 'auth')?.status).toBe('fail');
  });

  it('becomes runtime-ready only after a passing live auth smoke', () => {
    const report = runDoctor({ ...baseInput(), auth: { mode: 'live', status: 'pass' } }, NOW);
    expect(report.status).toBe('ready');
    expect(report.installedReady).toBe(true);
    expect(report.runtimeReady).toBe(true);
    expect(report.productionReady).toBe(true);
    expect(report.authSmoke).toBe('pass');
  });

  it('diagnoses a plugin scope mismatch', () => {
    const report = runDoctor(
      {
        ...baseInput(),
        plugin: { manifestValid: true, installedScope: 'user', version: '0.0.0' },
      },
      NOW,
    );
    expect(report.status).toBe('not-ready');
    expect(report.installedReady).toBe(false);
    expect(report.issues[0]).toBe(
      'plugin-scope: installed at user scope but project scope was requested',
    );
  });

  it('rejects an undiscovered explicit model but accepts inherit', () => {
    const missing = runDoctor(
      {
        ...baseInput(),
        models: { available: true, requested: 'not-installed', discovered: ['gpt-6.1-sol'] },
      },
      NOW,
    );
    expect(missing.status).toBe('not-ready');
    expect(missing.issues).toContain(
      'models: requested model not-installed is not in the discovered catalog',
    );

    const inherited = runDoctor(
      {
        ...baseInput(),
        models: { available: true, requested: 'inherit', discovered: [] },
      },
      NOW,
    );
    expect(inherited.status).toBe('ready');
  });

  it('fails malformed or missing hook registrations', () => {
    const malformed = runDoctor({ ...baseInput(), hooks: { registered: 9, malformed: 1 } }, NOW);
    expect(malformed.status).toBe('not-ready');
    expect(malformed.issues).toContain('hooks: 1 malformed hook registrations');

    const missing = runDoctor({ ...baseInput(), hooks: { registered: 8, malformed: 0 } }, NOW);
    expect(missing.status).toBe('not-ready');
    expect(missing.issues).toContain('hooks: 8 hooks registered; 9 expected');
  });

  it('fails missing CLI, engine, worktree, plugin manifest, settings or state checks', () => {
    const report = runDoctor(
      {
        ...baseInput(),
        cli: { available: false },
        engine: { available: false, backend: 'exec' },
        worktree: { available: false, message: 'git worktree unsupported' },
        plugin: { manifestValid: false, installedScope: 'none' },
        settings: { valid: false, path: path.join(tmpdir(), 'bad.json') },
        state: { writable: false },
      },
      NOW,
    );
    expect(report.status).toBe('not-ready');
    expect(report.issues).toEqual(
      expect.arrayContaining([
        'cli: droid executable is unavailable',
        'engine: exec engine is unavailable',
        'worktree: worktree isolation is unavailable: git worktree unsupported',
        'plugin-scope: plugin manifest is invalid',
        'settings: settings do not match the DroidKit schema',
        'state: state root is not writable',
      ]),
    );
  });

  it('warns when a requested live smoke does not run', () => {
    const report = runDoctor({ ...baseInput(), auth: { mode: 'live', status: 'skipped' } }, NOW);
    expect(report.status).toBe('ready-with-warnings');
    expect(report.installedReady).toBe(true);
    expect(report.runtimeReady).toBe(false);
    expect(report.issues).toContain('auth: live auth smoke was requested but did not run');
  });

  it('skips the optional state probe without claiming a failure', () => {
    const input = baseInput();
    delete (input as { state?: unknown }).state;
    const report = runDoctor(input, NOW);
    expect(report.status).toBe('ready');
    expect(report.checks.find((check) => check.id === 'state')?.status).toBe('skipped');
  });

  it('treats skip mode as skipped even if a caller-supplied auth status says fail', () => {
    const report = runDoctor({ ...baseInput(), auth: { mode: 'skip', status: 'fail' } }, NOW);
    expect(report.status).toBe('ready');
    expect(report.authSmoke).toBe('skipped');
    expect(report.runtimeReady).toBe(false);
  });

  it('rejects unknown probe fields and an invalid clock', () => {
    expect(() => runDoctor({ ...baseInput(), unexpected: true }, NOW)).toThrow();
    expect(() => runDoctor(baseInput(), new Date('not a date'))).toThrow(
      'doctor clock returned an invalid date',
    );
  });
});
