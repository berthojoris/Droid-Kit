import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  redactSensitiveText,
  runProcess,
  type MissionExecutorPort,
  type MissionTaskResult,
} from '@droidkit/core';

export interface DroidExecMissionExecutorOptions {
  readonly command?: string;
  readonly timeoutMs?: number;
  readonly autonomy?: 'off' | 'low' | 'medium';
}

/**
 * Live MissionExecutorPort backed by `droid exec` using the host's native `droid login` auth.
 * Never requires FACTORY_API_KEY, never uses a shell, and writes prompts via a scoped temp file
 * inside `.dk/missions/<id>/prompts/` so prompt bodies never appear in argv or logs.
 */
export const createDroidExecMissionExecutor = (
  options: DroidExecMissionExecutorOptions = {},
): MissionExecutorPort => {
  const command = options.command ?? process.env['DK_MISSION_EXEC_COMMAND'] ?? 'droid';
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  const autonomy = options.autonomy ?? 'low';

  return {
    execute: async (input): Promise<MissionTaskResult> => {
      if (input.signal.aborted) {
        return { status: 'blocked', summary: 'aborted before launch' };
      }

      const promptDir = path.join(input.cwd, '.dk', 'missions', input.missionId, 'prompts');
      await mkdir(promptDir, { recursive: true });
      const promptFile = path.join(
        promptDir,
        `${input.taskId}-a${String(input.attempt)}-${randomUUID().slice(0, 8)}.txt`,
      );
      await writeFile(promptFile, input.prompt, 'utf8');

      try {
        const result = await runProcess({
          command,
          args: [
            'exec',
            '--file',
            promptFile,
            '--auto',
            autonomy,
            '--cwd',
            input.cwd,
            '--output-format',
            'json',
          ],
          cwd: input.cwd,
          timeoutMs,
          signal: input.signal,
        });

        if (result.status === 'aborted') {
          return { status: 'blocked', summary: 'mission task aborted' };
        }
        if (result.status === 'timeout') {
          return { status: 'failed', summary: 'droid exec timed out' };
        }
        if (result.status === 'output-overflow') {
          return { status: 'failed', summary: 'droid exec output exceeded cap' };
        }
        if (result.code === 0) {
          const safeSummary = redactSensitiveText(result.stdout.trim()).slice(0, 500);
          return {
            status: 'completed',
            exitCode: 0,
            summary: safeSummary.length > 0 ? safeSummary : 'droid exec completed',
          };
        }
        const safeErr = redactSensitiveText((result.stderr || result.stdout).trim()).slice(0, 500);
        return {
          status: 'failed',
          ...(result.code !== null ? { exitCode: result.code } : {}),
          summary:
            safeErr.length > 0 ? safeErr : `droid exec exited with code ${String(result.code)}`,
        };
      } catch (error) {
        const message = redactSensitiveText(
          error instanceof Error ? error.message : String(error),
        ).slice(0, 300);
        return { status: 'blocked', summary: `droid exec unavailable: ${message}` };
      }
    },
  };
};
