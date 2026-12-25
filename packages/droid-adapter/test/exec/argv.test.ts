import path from 'node:path';

import { describe, expect, it } from 'vitest';

import type { AgentSpec } from '@droidkit/core';

import { buildExecArgv } from '../../src/exec/argv.js';

const cwd = path.resolve(process.cwd());

const spec = (overrides: Partial<AgentSpec> = {}): AgentSpec => ({
  role: 'executor',
  cwd,
  allowedTools: [],
  timeoutMs: 30_000,
  taskId: 'T016',
  promptRef: 'prompt.md',
  ...overrides,
});

describe('buildExecArgv', () => {
  it('uses JSON-RPC mode without one-shot settings or a prompt file', () => {
    const argv = buildExecArgv({
      spec: spec({ modelId: 'gpt-6.1-sol', autonomy: 'medium', effort: 'high' }),
      outputFormat: 'stream-jsonrpc',
    });

    expect(argv).toEqual([
      'exec',
      '--input-format',
      'stream-jsonrpc',
      '--output-format',
      'stream-jsonrpc',
      '--cwd',
      cwd,
    ]);
    expect(argv).not.toContain('--skip-permissions-unsafe');
  });

  it('builds a one-shot argv with separated values', () => {
    const argv = buildExecArgv({
      spec: spec({
        modelId: 'gpt-6.1-sol',
        autonomy: 'medium',
        effort: 'high',
        allowedTools: ['Read', 'Grep'],
      }),
      promptFile: 'prompt.md',
      outputFormat: 'json',
      resumeSessionId: 'sess_1',
    });

    expect(argv).toEqual([
      'exec',
      '--output-format',
      'json',
      '--cwd',
      cwd,
      '--file',
      path.resolve('prompt.md'),
      '--session-id',
      'sess_1',
      '--auto',
      'medium',
      '--model',
      'gpt-6.1-sol',
      '--reasoning-effort',
      'high',
      '--only-tools',
      'Read,Grep',
    ]);
    expect(argv).not.toContain('--skip-permissions-unsafe');
  });

  it('omits autonomy when inheriting and requires a prompt for one-shot mode', () => {
    expect(
      buildExecArgv({
        spec: spec({ autonomy: 'inherit' }),
        promptFile: 'prompt.md',
        outputFormat: 'stream-json',
      }),
    ).not.toContain('--auto');
    expect(() => buildExecArgv({ spec: spec(), outputFormat: 'json' })).toThrow(
      /prompt file is required/,
    );
  });

  it('rejects values that could be parsed as another flag', () => {
    expect(() => buildExecArgv({ spec: spec({ modelId: '--auto' }) })).toThrow(/flag prefix/);
    expect(() => buildExecArgv({ spec: spec({ allowedTools: ['Read,Write'] }) })).toThrow(/commas/);
    expect(() => buildExecArgv({ spec: spec({ cwd: '' }) })).toThrow(/must be non-empty/);
    expect(() => buildExecArgv({ spec: spec({ cwd: `${cwd}\n--auto` }) })).toThrow(
      /control characters/,
    );
  });
});
