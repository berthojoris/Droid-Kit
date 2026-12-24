import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

import { PlatformError } from './errors.js';
import { isAbsoluteHostPath } from './paths.js';

export type ProcessStatus = 'exited' | 'timeout' | 'aborted' | 'output-overflow';

export interface ProcessResult {
  readonly status: ProcessStatus;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  /** True when a byte cap was hit; the captured stream then holds only its prefix. */
  readonly outputTruncated: boolean;
}

export interface ProcessRunOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd: string;
  /** Source environment; nothing is inherited unless named by `envAllowlist`. */
  readonly env?: NodeJS.ProcessEnv;
  readonly envAllowlist?: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
}

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface ProcessDeps {
  readonly spawn?: SpawnFn;
  readonly platform?: NodeJS.Platform;
  readonly now?: () => number;
  /** Upper bound for waiting on Windows `taskkill` before falling back to `child.kill`. */
  readonly killDeadlineMs?: number;
}

/** Variables a child needs to resolve executables and temp paths on the three supported OSes. */
export const DEFAULT_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'SYSTEMROOT',
  'COMSPEC',
  'PATHEXT',
  'APPDATA',
  'LOCALAPPDATA',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
] as const;

export const DEFAULT_MAX_OUTPUT_BYTES = 1_048_576;
const DEFAULT_KILL_DEADLINE_MS = 3_000;

/** Empty, NUL or line-broken argv entries only arise from a command flattened into a shell string. */
const FORBIDDEN_ARGV_CHARS = /[\0\r\n]/;

const assertArgvEntry = (value: string, role: string): void => {
  if (value.length === 0 || FORBIDDEN_ARGV_CHARS.test(value)) {
    throw new PlatformError(
      'invalid-process-options',
      `${role} entries must be non-empty and must not contain NUL or line breaks`,
    );
  }
};

const assertPositiveInt = (value: number, role: string): void => {
  if (!Number.isInteger(value) || value < 1) {
    throw new PlatformError(
      'invalid-process-options',
      `${role} must be a positive integer, received ${String(value)}`,
    );
  }
};

const selectEnv = (
  source: NodeJS.ProcessEnv,
  allowlist: readonly string[],
  platform: NodeJS.Platform,
): NodeJS.ProcessEnv => {
  const selected: NodeJS.ProcessEnv = {};
  if (platform !== 'win32') {
    for (const key of allowlist) {
      const value = source[key];
      if (value !== undefined) selected[key] = value;
    }
    return selected;
  }

  // Windows environment names are case-insensitive, so an allowlisted PATH must also match Path.
  const byLowercase = new Map<string, string>();
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined) byLowercase.set(key.toLowerCase(), key);
  }
  for (const allowed of allowlist) {
    const actualKey = byLowercase.get(allowed.toLowerCase());
    if (actualKey === undefined) continue;
    const value = source[actualKey];
    if (value !== undefined) selected[actualKey] = value;
  }
  return selected;
};

const runTaskkill = async (pid: number, spawnImpl: SpawnFn, deadlineMs: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, deadlineMs);
    try {
      const killer = spawnImpl('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        shell: false,
        stdio: 'ignore',
      });
      killer.once('error', finish);
      killer.once('close', finish);
    } catch {
      finish();
    }
  });
};

const terminateChild = async (
  child: ChildProcess,
  platform: NodeJS.Platform,
  spawnImpl: SpawnFn,
  killDeadlineMs: number,
): Promise<void> => {
  if (child.exitCode !== null || child.signalCode !== null) {
    child.kill();
    return;
  }
  if (platform === 'win32' && child.pid !== undefined) {
    await runTaskkill(child.pid, spawnImpl, killDeadlineMs);
    // taskkill can be absent or denied; the tracked handle is the fallback.
    child.kill('SIGKILL');
    return;
  }
  child.kill('SIGKILL');
};

interface ByteBudget {
  bytes: number;
}

const captureChunk = (
  chunks: Buffer[],
  budget: ByteBudget,
  chunk: Buffer,
  cap: number,
): boolean => {
  const remaining = cap - budget.bytes;
  if (remaining <= 0) return true;
  const accepted = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
  chunks.push(accepted);
  budget.bytes += accepted.length;
  return chunk.length > remaining;
};

/**
 * Runs `command` as an argv vector with `shell: false`. The returned status distinguishes a
 * normal exit from timeout, abort and output-cap termination; only the spawned child (and its
 * descendants on Windows) is signalled, never a process group or a name-matched process.
 */
export const runProcess = (
  options: ProcessRunOptions,
  deps: ProcessDeps = {},
): Promise<ProcessResult> =>
  new Promise<ProcessResult>((resolve, reject) => {
    const spawnImpl: SpawnFn = deps.spawn ?? spawn;
    const platform = deps.platform ?? process.platform;
    const now = deps.now ?? Date.now;
    const killDeadlineMs = deps.killDeadlineMs ?? DEFAULT_KILL_DEADLINE_MS;
    const startedAt = now();

    try {
      assertArgvEntry(options.command, 'command');
      for (const arg of options.args ?? []) assertArgvEntry(arg, 'argument');
      if (!isAbsoluteHostPath(options.cwd)) {
        throw new PlatformError(
          'invalid-process-options',
          `cwd must be an absolute path: ${JSON.stringify(options.cwd)}`,
        );
      }
      if (options.timeoutMs !== undefined) assertPositiveInt(options.timeoutMs, 'timeoutMs');
      if (options.maxStdoutBytes !== undefined) {
        assertPositiveInt(options.maxStdoutBytes, 'maxStdoutBytes');
      }
      if (options.maxStderrBytes !== undefined) {
        assertPositiveInt(options.maxStderrBytes, 'maxStderrBytes');
      }
    } catch (error) {
      reject(
        error instanceof PlatformError
          ? error
          : new PlatformError(
              'invalid-process-options',
              error instanceof Error ? error.message : String(error),
              error,
            ),
      );
      return;
    }

    const stdoutCap = options.maxStdoutBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const stderrCap = options.maxStderrBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const stdoutBudget: ByteBudget = { bytes: 0 };
    const stderrBudget: ByteBudget = { bytes: 0 };

    const emptyResult = (status: ProcessStatus): ProcessResult => ({
      status,
      code: null,
      signal: null,
      stdout: '',
      stderr: '',
      durationMs: now() - startedAt,
      outputTruncated: false,
    });

    const signal = options.signal;
    const isAborted = (): boolean => signal?.aborted === true;

    if (isAborted()) {
      resolve(emptyResult('aborted'));
      return;
    }

    let settled = false;
    let termination: ProcessStatus | null = null;
    let outputTruncated = false;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let forceTimer: NodeJS.Timeout | undefined;

    const finish = (
      code: number | null,
      signal: NodeJS.Signals | null,
      status: ProcessStatus,
    ): void => {
      if (settled) return;
      settled = true;
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      if (forceTimer !== undefined) clearTimeout(forceTimer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({
        status,
        code,
        signal,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        durationMs: now() - startedAt,
        outputTruncated,
      });
    };

    const fail = (error: PlatformError): void => {
      if (settled) return;
      settled = true;
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      if (forceTimer !== undefined) clearTimeout(forceTimer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(error);
    };

    const requestTermination = (reason: ProcessStatus): void => {
      if (termination !== null || settled) return;
      termination = reason;
      // Install the bound before starting the asynchronous kill: a very fast close must not leave
      // a timer behind that keeps the host process alive.
      forceTimer = setTimeout(() => {
        finish(child.exitCode, child.signalCode, reason);
      }, killDeadlineMs);
      void terminateChild(child, platform, spawnImpl, killDeadlineMs).catch(() => undefined);
    };

    const onAbort = (): void => {
      requestTermination('aborted');
    };

    const child = ((): ChildProcess => {
      try {
        return spawnImpl(options.command, [...(options.args ?? [])], {
          cwd: options.cwd,
          env: selectEnv(
            options.env ?? process.env,
            options.envAllowlist ?? DEFAULT_ENV_ALLOWLIST,
            platform,
          ),
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (cause) {
        throw new PlatformError(
          'process-spawn-failed',
          `cannot spawn ${JSON.stringify(options.command)}: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
          cause,
        );
      }
    })();

    child.once('error', (error) => {
      fail(
        new PlatformError(
          'process-spawn-failed',
          `cannot spawn ${JSON.stringify(options.command)}: ${error.message}`,
          error,
        ),
      );
    });

    child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      finish(code, signal, termination ?? 'exited');
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (captureChunk(stdoutChunks, stdoutBudget, chunk, stdoutCap)) {
        outputTruncated = true;
        requestTermination('output-overflow');
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (captureChunk(stderrChunks, stderrBudget, chunk, stderrCap)) {
        outputTruncated = true;
        requestTermination('output-overflow');
      }
    });

    if (options.timeoutMs !== undefined) {
      timeoutTimer = setTimeout(() => {
        requestTermination('timeout');
      }, options.timeoutMs);
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
    // Close the check-then-subscribe window: an abort that landed between the early return and
    // listener registration must still terminate the child.
    if (options.signal?.aborted === true) onAbort();
  });

export type LineProcessStatus =
  'exited' | 'aborted' | 'timeout' | 'output-overflow' | 'spawn-failed';

export interface LineProcessExit {
  readonly status: LineProcessStatus;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
  readonly outputTruncated: boolean;
  readonly durationMs: number;
}

export interface LineProcessOptions extends Omit<ProcessRunOptions, 'maxStdoutBytes'> {
  /** Maximum UTF-8 bytes in one stdout line before the process is terminated. */
  readonly maxLineBytes?: number;
  /** Maximum queued lines before the consumer is considered too slow. */
  readonly maxQueuedLines?: number;
}

/**
 * A long-lived stdout line stream with an argv-only child, a writable stdin and a settled exit.
 * It is the transport for newline-delimited protocols; the consumer owns framing and validation.
 */
export interface LineProcess {
  readonly pid: number | undefined;
  readonly lines: AsyncIterable<string>;
  writeLine(line: string): Promise<void>;
  readonly exit: Promise<LineProcessExit>;
  terminate(reason?: 'aborted' | 'timeout'): Promise<LineProcessExit>;
}

const DEFAULT_MAX_LINE_BYTES = 1_048_576;
const DEFAULT_MAX_QUEUED_LINES = 4_096;

class AsyncLineQueue {
  private readonly values: string[] = [];
  private readonly waiters = new Set<() => void>();
  private closed = false;

  get size(): number {
    return this.values.length;
  }

  push(value: string): void {
    if (this.closed) return;
    this.values.push(value);
    this.wake();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.wake();
  }

  async *iterate(): AsyncGenerator<string> {
    for (;;) {
      while (this.values.length === 0 && !this.closed) {
        await new Promise<void>((resolve) => {
          this.waiters.add(resolve);
        });
      }
      const value = this.values.shift();
      if (value !== undefined) {
        yield value;
        continue;
      }
      if (this.closed) return;
    }
  }

  private wake(): void {
    for (const resolve of this.waiters) resolve();
    this.waiters.clear();
  }
}

const assertLineProcessOptions = (options: LineProcessOptions): void => {
  assertArgvEntry(options.command, 'command');
  for (const arg of options.args ?? []) assertArgvEntry(arg, 'argument');
  if (!isAbsoluteHostPath(options.cwd)) {
    throw new PlatformError(
      'invalid-process-options',
      `cwd must be an absolute path: ${JSON.stringify(options.cwd)}`,
    );
  }
  if (options.timeoutMs !== undefined) assertPositiveInt(options.timeoutMs, 'timeoutMs');
  if (options.maxLineBytes !== undefined) assertPositiveInt(options.maxLineBytes, 'maxLineBytes');
  if (options.maxQueuedLines !== undefined) {
    assertPositiveInt(options.maxQueuedLines, 'maxQueuedLines');
  }
  if (options.maxStderrBytes !== undefined) {
    assertPositiveInt(options.maxStderrBytes, 'maxStderrBytes');
  }
};

/**
 * Spawns an argv-only process and exposes newline-delimited stdout. The child gets only the
 * allowlisted environment, never a shell. Abort, timeout, line/stderr caps and a slow consumer
 * all terminate only the tracked child (and its descendants on Windows).
 */
export const startLineProcess = (
  options: LineProcessOptions,
  deps: ProcessDeps = {},
): LineProcess => {
  const spawnImpl: SpawnFn = deps.spawn ?? spawn;
  const platform = deps.platform ?? process.platform;
  const now = deps.now ?? Date.now;
  const killDeadlineMs = deps.killDeadlineMs ?? DEFAULT_KILL_DEADLINE_MS;
  const startedAt = now();
  const queue = new AsyncLineQueue();
  const lineCap = options.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  const queueCap = options.maxQueuedLines ?? DEFAULT_MAX_QUEUED_LINES;
  const stderrCap = options.maxStderrBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  try {
    assertLineProcessOptions(options);
  } catch (error) {
    throw error instanceof PlatformError
      ? error
      : new PlatformError(
          'invalid-process-options',
          error instanceof Error ? error.message : String(error),
          error,
        );
  }

  if (options.signal?.aborted === true) {
    queue.close();
    const abortExit: LineProcessExit = {
      status: 'aborted',
      code: null,
      signal: null,
      stderr: '',
      outputTruncated: false,
      durationMs: 0,
    };
    return {
      pid: undefined,
      lines: queue.iterate(),
      writeLine: () =>
        Promise.reject(new PlatformError('process-stdin-closed', 'process was never started')),
      exit: Promise.resolve(abortExit),
      terminate: () => Promise.resolve(abortExit),
    };
  }

  let child: ChildProcess;
  try {
    child = spawnImpl(options.command, [...(options.args ?? [])], {
      cwd: options.cwd,
      env: selectEnv(
        options.env ?? process.env,
        options.envAllowlist ?? DEFAULT_ENV_ALLOWLIST,
        platform,
      ),
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (cause) {
    throw new PlatformError(
      'process-spawn-failed',
      `cannot spawn ${JSON.stringify(options.command)}: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      cause,
    );
  }

  const stderrChunks: Buffer[] = [];
  const stderrBudget: ByteBudget = { bytes: 0 };
  const decoder = new StringDecoder('utf8');
  let pending = '';
  let outputTruncated = false;
  let settled = false;
  let termination: LineProcessStatus | null = null;
  let timeoutTimer: NodeJS.Timeout | undefined;
  let forceTimer: NodeJS.Timeout | undefined;
  let forceFinish: ((reason: LineProcessStatus) => void) | undefined;

  const exit = new Promise<LineProcessExit>((resolve) => {
    const finish = (
      status: LineProcessStatus,
      code: number | null,
      signal: NodeJS.Signals | null,
    ): void => {
      if (settled) return;
      settled = true;
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
      if (forceTimer !== undefined) clearTimeout(forceTimer);
      options.signal?.removeEventListener('abort', onAbort);
      queue.close();
      resolve({
        status,
        code,
        signal,
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        outputTruncated,
        durationMs: now() - startedAt,
      });
    };
    forceFinish = (reason) => {
      finish(reason, child.exitCode, child.signalCode);
    };

    const requestTermination = (reason: 'aborted' | 'timeout' | 'output-overflow'): void => {
      if (termination !== null || settled) return;
      termination = reason;
      forceTimer = setTimeout(() => {
        finish(reason, child.exitCode, child.signalCode);
      }, killDeadlineMs);
      void terminateChild(child, platform, spawnImpl, killDeadlineMs).catch(() => undefined);
    };

    const emit = (line: string): void => {
      if (line.trim().length === 0) return;
      if (queue.size >= queueCap) {
        outputTruncated = true;
        requestTermination('output-overflow');
        return;
      }
      queue.push(line);
    };

    const failOverflow = (): void => {
      outputTruncated = true;
      requestTermination('output-overflow');
    };

    const consume = (chunk: Buffer, flush: boolean): void => {
      pending += decoder.write(chunk);
      while (pending.includes('\n')) {
        const index = pending.indexOf('\n');
        const raw = pending.slice(0, index);
        pending = pending.slice(index + 1);
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        if (Buffer.byteLength(line, 'utf8') > lineCap) {
          failOverflow();
        } else {
          emit(line);
        }
      }
      if (flush) {
        pending += decoder.end();
        if (pending.length > 0) {
          const line = pending.endsWith('\r') ? pending.slice(0, -1) : pending;
          if (Buffer.byteLength(line, 'utf8') > lineCap) {
            failOverflow();
          } else {
            emit(line);
          }
          pending = '';
        }
      }
      if (Buffer.byteLength(pending, 'utf8') > lineCap) failOverflow();
    };

    const onAbort = (): void => {
      requestTermination('aborted');
    };

    child.once('error', (error) => {
      if (!settled) {
        stderrChunks.push(Buffer.from(error.message, 'utf8'));
        finish('spawn-failed', null, null);
      }
    });

    child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      consume(Buffer.alloc(0), true);
      finish(termination ?? 'exited', code, signal);
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      consume(chunk, false);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (captureChunk(stderrChunks, stderrBudget, chunk, stderrCap)) {
        outputTruncated = true;
        requestTermination('output-overflow');
      }
    });

    if (options.timeoutMs !== undefined) {
      timeoutTimer = setTimeout(() => {
        requestTermination('timeout');
      }, options.timeoutMs);
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (options.signal?.aborted === true) onAbort();
  });

  const writeLine = (line: string): Promise<void> => {
    if (settled) {
      return Promise.reject(new PlatformError('process-stdin-closed', 'process has exited'));
    }
    if (line.length === 0 || /[\0\r\n]/.test(line)) {
      return Promise.reject(
        new PlatformError(
          'invalid-process-options',
          'a protocol line must be non-empty and must not contain NUL or line breaks',
        ),
      );
    }
    if (Buffer.byteLength(line, 'utf8') > lineCap) {
      return Promise.reject(
        new PlatformError('invalid-process-options', 'a protocol line exceeds maxLineBytes'),
      );
    }
    const stdin = child.stdin;
    if (stdin === null || stdin.destroyed || stdin.writableEnded) {
      return Promise.reject(new PlatformError('process-stdin-closed', 'child stdin is closed'));
    }
    return new Promise<void>((resolve, reject) => {
      stdin.write(`${line}\n`, (error) => {
        if (error !== null && error !== undefined) {
          reject(new PlatformError('process-stdin-closed', error.message, error));
          return;
        }
        resolve();
      });
    });
  };

  const terminate = (reason: 'aborted' | 'timeout' = 'aborted'): Promise<LineProcessExit> => {
    if (!settled) {
      if (termination === null) {
        termination = reason;
        forceTimer = setTimeout(() => {
          forceFinish?.(reason);
        }, killDeadlineMs);
        void terminateChild(child, platform, spawnImpl, killDeadlineMs).catch(() => undefined);
      }
    }
    return exit;
  };

  return {
    pid: child.pid,
    lines: queue.iterate(),
    writeLine,
    exit,
    terminate,
  };
};
