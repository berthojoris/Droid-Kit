import { performance } from 'node:perf_hooks';

import { runProcess } from '../platform/process.js';

export interface CommandBenchmarkProbeOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd: string;
  readonly timeoutMs?: number;
}

export interface CommandBenchmarkSample {
  readonly ok: boolean;
  readonly valueMs?: number;
  readonly exitCode: number | null;
  readonly reason?: string;
}

/**
 * Argv-only (`shell: false`) benchmark probe measuring wall-clock execution duration in ms.
 * Fails closed on non-zero exit codes, timeouts, aborts and output overflow.
 */
export const runCommandBenchmarkSample = async (
  options: CommandBenchmarkProbeOptions,
  signal?: AbortSignal,
): Promise<CommandBenchmarkSample> => {
  const start = performance.now();
  const result = await runProcess({
    command: options.command,
    args: options.args ?? [],
    cwd: options.cwd,
    timeoutMs: options.timeoutMs ?? 60_000,
    ...(signal !== undefined ? { signal } : {}),
  });
  const elapsedMs = performance.now() - start;

  if (result.status !== 'exited') {
    return {
      ok: false,
      exitCode: result.code,
      reason: `benchmark terminated with status ${result.status}`,
    };
  }
  if (result.code !== 0) {
    return {
      ok: false,
      exitCode: result.code,
      reason: `benchmark exited with code ${String(result.code)}`,
    };
  }
  return {
    ok: true,
    valueMs: Math.max(elapsedMs, 0.001),
    exitCode: 0,
  };
};
