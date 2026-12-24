import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PlatformError, startLineProcess } from '../../src/platform/index.js';

const NODE = process.execPath;

const collect = async (lines: AsyncIterable<string>): Promise<string[]> => {
  const values: string[] = [];
  for await (const line of lines) values.push(line);
  return values;
};

describe('startLineProcess', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'omd line process '));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  it('frames CRLF, split chunks and a final line without a newline', async () => {
    const process = startLineProcess({
      command: NODE,
      args: [
        '-e',
        "process.stdout.write('one\\npar'); setTimeout(() => process.stdout.write('tial\\r\\ntwo\\nlast'), 20)",
      ],
      cwd: workspace,
    });

    expect(await collect(process.lines)).toEqual(['one', 'partial', 'two', 'last']);
    const exit = await process.exit;
    expect(exit.status).toBe('exited');
    expect(exit.code).toBe(0);
    expect(exit.outputTruncated).toBe(false);
  });

  it('writes protocol lines to stdin and rejects embedded line breaks', async () => {
    const process = startLineProcess({
      command: NODE,
      args: [
        '-e',
        "process.stdin.setEncoding('utf8');let buffer = '';process.stdin.on('data', (chunk) => { buffer += chunk; for (;;) { const index = buffer.indexOf('\\n'); if (index < 0) break; const line = buffer.slice(0, index); buffer = buffer.slice(index + 1); process.stdout.write('echo:' + line + '\\n'); } });process.stdin.on('end', () => process.exit(0));",
      ],
      cwd: workspace,
    });

    await expect(process.writeLine('bad\nline')).rejects.toMatchObject({
      code: 'invalid-process-options',
    });
    await expect(process.writeLine('bad\rline')).rejects.toMatchObject({
      code: 'invalid-process-options',
    });
    await expect(process.writeLine('')).rejects.toMatchObject({
      code: 'invalid-process-options',
    });

    const iterator = process.lines[Symbol.asyncIterator]();
    await process.writeLine('{"jsonrpc":"2.0","id":"1"}');
    expect(await iterator.next()).toEqual({
      done: false,
      value: 'echo:{"jsonrpc":"2.0","id":"1"}',
    });
    await process.terminate();
    expect((await process.exit).status).toBe('aborted');
  });

  it('terminates on abort and reports the reason', async () => {
    const controller = new AbortController();
    const process = startLineProcess({
      command: NODE,
      args: ['-e', 'setInterval(() => undefined, 60000)'],
      cwd: workspace,
      signal: controller.signal,
    });

    controller.abort();
    const exit = await process.exit;
    expect(exit.status).toBe('aborted');
    expect(exit.outputTruncated).toBe(false);
  });

  it('rejects oversized stdout lines and slow consumers', async () => {
    const oversized = startLineProcess({
      command: NODE,
      args: ['-e', "process.stdout.write('x'.repeat(300) + '\\n')"],
      cwd: workspace,
      maxLineBytes: 64,
    });
    expect((await oversized.exit).status).toBe('output-overflow');
    expect((await oversized.exit).outputTruncated).toBe(true);

    const slow = startLineProcess({
      command: NODE,
      args: [
        '-e',
        "let index = 0; const timer = setInterval(() => { process.stdout.write('line-' + index + '\\n'); if (++index === 20) clearInterval(timer); }, 5)",
      ],
      cwd: workspace,
      maxQueuedLines: 2,
    });
    expect((await slow.exit).status).toBe('output-overflow');
  });

  it('rejects writes after the child exits', async () => {
    const process = startLineProcess({
      command: NODE,
      args: ['-e', 'process.exit(0)'],
      cwd: workspace,
    });
    await process.exit;
    const error = await process.writeLine('{}').catch((value: unknown) => value);
    expect(error).toBeInstanceOf(PlatformError);
    expect(error).toMatchObject({ code: 'process-stdin-closed' });
  });
});
