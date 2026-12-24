import path from 'node:path';

import { PortError, type AgentSpec } from '@omd/core';

export type ExecOutputFormat = 'json' | 'stream-json' | 'stream-jsonrpc';

export interface ExecArgvOptions {
  readonly spec: AgentSpec;
  /** Absolute prompt file for one-shot modes; omitted in JSON-RPC mode. */
  readonly promptFile?: string;
  readonly outputFormat?: ExecOutputFormat;
  readonly resumeSessionId?: string;
}

const FLAG_PREFIX = /^-/;
const CONTROL = /[\0\r\n]/;

const assertValue = (value: string, role: string): void => {
  if (value.length === 0 || CONTROL.test(value)) {
    throw new PortError('invalid-input', `${role} must be non-empty without control characters`);
  }
  if (FLAG_PREFIX.test(value)) {
    throw new PortError('invalid-input', `${role} must not start with a flag prefix`);
  }
};

/**
 * Builds the argv vector for `droid exec`. Every value stays a separate argv entry and the
 * unsafe permission bypass is never emitted, whatever the caller asks for.
 */
export const buildExecArgv = (options: ExecArgvOptions): string[] => {
  const { spec } = options;
  assertValue(spec.cwd, 'cwd');
  if (spec.modelId !== undefined) assertValue(spec.modelId, 'modelId');
  if (spec.effort !== undefined) assertValue(spec.effort, 'effort');
  if (options.resumeSessionId !== undefined) {
    assertValue(options.resumeSessionId, 'resumeSessionId');
  }
  for (const tool of spec.allowedTools) {
    assertValue(tool, 'allowed tool');
    if (tool.includes(',')) {
      throw new PortError('invalid-input', 'allowed tool names must not contain commas');
    }
  }

  const outputFormat = options.outputFormat ?? 'stream-json';
  if (outputFormat === 'stream-jsonrpc') {
    return [
      'exec',
      '--input-format',
      'stream-jsonrpc',
      '--output-format',
      'stream-jsonrpc',
      '--cwd',
      spec.cwd,
    ];
  }

  if (options.promptFile === undefined) {
    throw new PortError('invalid-input', 'a prompt file is required for one-shot exec');
  }
  assertValue(options.promptFile, 'promptFile');

  const argv = [
    'exec',
    '--output-format',
    outputFormat,
    '--cwd',
    spec.cwd,
    '--file',
    path.resolve(options.promptFile),
  ];

  if (options.resumeSessionId !== undefined) {
    argv.push('--session-id', options.resumeSessionId);
  }
  if (spec.autonomy === 'low' || spec.autonomy === 'medium' || spec.autonomy === 'high') {
    argv.push('--auto', spec.autonomy);
  }
  if (spec.modelId !== undefined) argv.push('--model', spec.modelId);
  if (spec.effort !== undefined) argv.push('--reasoning-effort', spec.effort);
  if (spec.allowedTools.length > 0) {
    argv.push('--only-tools', spec.allowedTools.join(','));
  }
  return argv;
};

export const DEFAULT_EXEC_PROMPT_FILE_MAX_BYTES = 1_048_576;
