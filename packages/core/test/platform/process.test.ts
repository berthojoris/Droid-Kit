import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_MAX_OUTPUT_BYTES,
  PlatformError,
  runProcess,
  type SpawnFn,
} from '../../src/platform/index.js';

const NODE = process.execPath;

describe('runProcess', () => {
  let workspace: string;
  const sentinels: ChildProcess[] = [];

  const startSentinel = (): ChildProcess => {
    const child = spawn(NODE, ['-e', 'setTimeout(() => undefined, 60000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    sentinels.push(child);
    return child;
  };

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'dk process '));
  });

  afterEach(async () => {
    for (const sentinel of sentinels.splice(0)) {
      if (sentinel.exitCode === null && sentinel.signalCode === null) sentinel.kill();
    }
    await rm(workspace, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('passes argv entries literally without a shell', async () => {
    const hostile = [
      '; rm -rf /',
      '&& echo pwned',
      '$(whoami)',
      '`id`',
      'a b\tc',
      'spaced ünïcode 日本 🧪',
    ];
    const result = await runProcess({
      command: NODE,
      args: ['-e', 'process.stdout.write(process.argv.slice(1).join("|"))', ...hostile],
      cwd: workspace,
    });

    expect(result.status).toBe('exited');
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(hostile.join('|'));
    expect(result.stderr).toBe('');
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('spawns in a directory with spaces and Unicode', async () => {
    const directory = path.join(workspace, 'spaced ünïcode 日本 🧪');
    await mkdir(directory);
    const result = await runProcess({
      command: NODE,
      args: ['-e', 'require("node:fs").writeFileSync("cwd.txt", process.cwd())'],
      cwd: directory,
    });

    expect(result).toMatchObject({ status: 'exited', code: 0, stderr: '' });
    expect(await readFile(path.join(directory, 'cwd.txt'), 'utf8')).toBe(await realpath(directory));
  });

  it('spawns with shell disabled and an allowlisted environment', async () => {
    let seenShell: unknown;
    let seenEnvKeys: readonly string[] = [];
    const spySpawn: SpawnFn = (command, args, options) => {
      seenShell = options.shell;
      seenEnvKeys = Object.keys(options.env ?? {});
      return spawn(command, args, options);
    };

    const result = await runProcess(
      {
        command: NODE,
        args: ['-e', 'process.stdout.write(process.env.DK_SECRET ?? "missing")'],
        cwd: workspace,
        env: { PATH: process.env['PATH'], DK_SECRET: 'leaked' },
        envAllowlist: ['PATH'],
      },
      { spawn: spySpawn },
    );

    expect(seenShell).toBe(false);
    expect(seenEnvKeys).toEqual(['PATH']);
    expect(result.stdout).toBe('missing');
  });

  it('passes only allowlisted variables that exist', async () => {
    const result = await runProcess({
      command: NODE,
      args: ['-e', 'process.stdout.write(process.env.DK_SECRET ?? "missing")'],
      cwd: workspace,
      env: { DK_SECRET: 'visible' },
      envAllowlist: ['DK_SECRET', 'DK_ABSENT'],
    });

    expect(result.stdout).toBe('visible');
  });

  it('reports a non-zero exit code and captured stderr', async () => {
    const result = await runProcess({
      command: NODE,
      args: ['-e', 'process.stderr.write("boom"); process.exit(3)'],
      cwd: workspace,
    });

    expect(result.status).toBe('exited');
    expect(result.code).toBe(3);
    expect(result.signal).toBeNull();
    expect(result.stderr).toBe('boom');
  });

  it('terminates the tracked child on timeout', async () => {
    const result = await runProcess({
      command: NODE,
      args: ['-e', 'setTimeout(() => undefined, 30000)'],
      cwd: workspace,
      timeoutMs: 250,
    });

    expect(result.status).toBe('timeout');
    expect(result.durationMs).toBeLessThan(10_000);
    expect(result.code).not.toBe(0);
  });

  it('terminates the tracked child when aborted', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, 150);
    try {
      const result = await runProcess({
        command: NODE,
        args: ['-e', 'setTimeout(() => undefined, 30000)'],
        cwd: workspace,
        signal: controller.signal,
      });
      expect(result.status).toBe('aborted');
    } finally {
      clearTimeout(timer);
    }
  });

  it('resolves as aborted without spawning when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let spawned = false;
    const spySpawn: SpawnFn = () => {
      spawned = true;
      throw new Error('must not spawn');
    };

    const result = await runProcess(
      { command: NODE, args: ['-e', 'void 0'], cwd: workspace, signal: controller.signal },
      { spawn: spySpawn },
    );

    expect(result.status).toBe('aborted');
    expect(spawned).toBe(false);
  });

  it('caps stdout bytes and stops the child that overflows them', async () => {
    const result = await runProcess({
      command: NODE,
      args: ['-e', 'process.stdout.write("x".repeat(200000))'],
      cwd: workspace,
      maxStdoutBytes: 1024,
    });

    expect(result.status).toBe('output-overflow');
    expect(result.outputTruncated).toBe(true);
    expect(result.stdout).toHaveLength(1024);
  });

  it('caps stderr bytes independently of stdout', async () => {
    const result = await runProcess({
      command: NODE,
      args: ['-e', 'process.stdout.write("ok"); process.stderr.write("e".repeat(40000))'],
      cwd: workspace,
      maxStdoutBytes: DEFAULT_MAX_OUTPUT_BYTES,
      maxStderrBytes: 100,
    });

    expect(result.status).toBe('output-overflow');
    expect(result.stdout).toBe('ok');
    expect(result.stderr).toHaveLength(100);
  });

  it('kills only the tracked child and leaves a sibling process alive', async () => {
    const sibling = startSentinel();
    await new Promise<void>((resolve, reject) => {
      sibling.once('spawn', resolve);
      sibling.once('error', reject);
    });

    const result = await runProcess({
      command: NODE,
      args: ['-e', 'setTimeout(() => undefined, 30000)'],
      cwd: workspace,
      timeoutMs: 250,
    });

    expect(result.status).toBe('timeout');
    expect(sibling.exitCode).toBeNull();
    expect(sibling.signalCode).toBeNull();
  });

  it('rejects a malformed executable with a typed spawn failure', async () => {
    await expect(
      runProcess({
        command: path.join(workspace, 'definitely-not-a-real-binary.exe'),
        cwd: workspace,
      }),
    ).rejects.toMatchObject({
      name: 'PlatformError',
      code: 'process-spawn-failed',
    });
  });

  it('rejects empty argv entries before spawning', async () => {
    let spawned = false;
    const spySpawn: SpawnFn = () => {
      spawned = true;
      throw new Error('must not spawn');
    };

    await expect(
      runProcess({ command: NODE, args: [''], cwd: workspace }, { spawn: spySpawn }),
    ).rejects.toMatchObject({ code: 'invalid-process-options' });
    expect(spawned).toBe(false);
  });

  it('rejects argv entries containing line breaks', async () => {
    await expect(
      runProcess({ command: NODE, args: ['line\nbreak'], cwd: workspace }),
    ).rejects.toBeInstanceOf(PlatformError);
  });

  it('rejects a relative working directory', async () => {
    await expect(
      runProcess({ command: NODE, args: ['-e', ''], cwd: 'relative/dir' }),
    ).rejects.toMatchObject({ code: 'invalid-process-options' });
  });
});
