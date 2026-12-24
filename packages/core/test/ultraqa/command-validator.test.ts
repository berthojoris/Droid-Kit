import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CommandValidator,
  PortError,
  evidenceSchema,
  runContextSchema,
  validatorSpecSchema,
  type RunContext,
  type ValidatorSpec,
} from '../../src/index.js';
import { ManualClock } from '../../src/testing/index.js';

const NODE = process.execPath;
const RUN_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const BASE = 'a'.repeat(40);
const AT = '2024-05-01T10:00:00.000Z';

describe('CommandValidator', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'omd command validator '));
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  const context = (): RunContext =>
    runContextSchema.parse({
      schemaVersion: 1,
      runId: RUN_ID,
      projectRoot: workspace,
      worktreePath: workspace,
      planRevision: 3,
      repoBase: BASE,
      taskId: 'T037-validator',
    });

  const spec = (argv: readonly string[], overrides: Partial<ValidatorSpec> = {}): ValidatorSpec =>
    validatorSpecSchema.parse({
      schemaVersion: 1,
      validatorId: 'val-command',
      kind: 'command',
      argv,
      cwd: '.',
      timeoutMs: 60_000,
      expectedExitCodes: [0],
      ...overrides,
    });

  const validator = (options: ConstructorParameters<typeof CommandValidator>[0] = {}) =>
    new CommandValidator({
      clock: new ManualClock(AT),
      newEvidenceId: () => 'ev-command',
      ...options,
    });

  it('derives pass from the exit code and returns bound evidence', async () => {
    const result = await validator().evaluate(
      spec([NODE, '-e', "console.log('looks green'); process.exit(0)"]),
      context(),
      new AbortController().signal,
    );

    expect(evidenceSchema.parse(result)).toEqual(result);
    expect(result).toMatchObject({
      evidenceId: 'ev-command',
      runId: RUN_ID,
      taskId: 'T037-validator',
      planRevision: 3,
      repoBase: BASE,
      cwd: '.',
      status: 'pass',
      exitCode: 0,
      startedAt: AT,
      endedAt: AT,
    });
    expect(result).not.toHaveProperty('stdout');
    expect(result).not.toHaveProperty('stderr');
  });

  it('records the expected diff digest when the caller supplies one', async () => {
    const diffSha = 'd'.repeat(64);
    const result = await validator().evaluate(
      spec([NODE, '-e', 'process.exit(0)']),
      context(),
      new AbortController().signal,
      diffSha,
    );

    expect(result).toMatchObject({ status: 'pass', diffSha });
  });

  it('does not trust success text when the command exits non-zero', async () => {
    const result = await validator().evaluate(
      spec([NODE, '-e', "console.log('PASS'); console.error('ok'); process.exit(1)"]),
      context(),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ status: 'fail', exitCode: 1 });
    expect(result.notes).toBeUndefined();
  });

  it('passes hostile argv entries literally without a shell', async () => {
    const injected = 'input; & echo pwned';
    const result = await validator().evaluate(
      spec([
        NODE,
        '-e',
        "process.exit(process.argv[1] === 'input; & echo pwned' ? 0 : 1)",
        injected,
      ]),
      context(),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ status: 'pass', exitCode: 0 });
  });

  it('resolves either separator against the checkout root', async () => {
    await mkdir(path.join(workspace, 'nested', 'child'), { recursive: true });
    const result = await validator().evaluate(
      spec([NODE, '-e', "process.stdout.write('ok')"], { cwd: 'nested\\child' }),
      context(),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ status: 'pass', cwd: 'nested\\child' });
  });

  it('keeps an expected non-zero exit failing for goal evidence', async () => {
    const result = await validator().evaluate(
      spec([NODE, '-e', 'process.exit(2)'], { expectedExitCodes: [2] }),
      context(),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ status: 'fail', exitCode: 2 });
  });

  it('reports a timeout as a failed run without an exit code', async () => {
    const result = await validator().evaluate(
      spec([NODE, '-e', 'setTimeout(() => process.exit(0), 5000)'], { timeoutMs: 200 }),
      context(),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ status: 'fail', notes: 'command timed out' });
    expect(result.exitCode).toBeUndefined();
  });

  it('reports an output-cap termination as failed, not green', async () => {
    const result = await validator({ maxOutputBytes: 128 }).evaluate(
      spec([NODE, '-e', "process.stdout.write('x'.repeat(10000))"]),
      context(),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ status: 'fail', notes: 'output limit exceeded' });
    expect(result.exitCode).toBeUndefined();
  });

  it('reports a command that cannot start as unknown', async () => {
    const result = await validator().evaluate(
      spec(['omd-command-that-does-not-exist-xyz'], { timeoutMs: 500 }),
      context(),
      new AbortController().signal,
    );

    expect(result).toMatchObject({ status: 'unknown', notes: 'command not started' });
    expect(result.exitCode).toBeUndefined();
  });

  it('rejects a pre-aborted signal and a cwd that resolves outside the checkout', async () => {
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      validator().evaluate(spec([NODE, '-e', 'process.exit(0)']), context(), aborted.signal),
    ).rejects.toMatchObject({ code: 'aborted' });

    const root = path.resolve(workspace);
    const escaping = path.resolve(root, '..', 'omd-outside');
    const escapingValidator = new CommandValidator({
      clock: new ManualClock(AT),
      pathFs: {
        realpath: (target) =>
          Promise.resolve(target === path.join(root, 'link') ? escaping : target),
      },
    });
    await expect(
      escapingValidator.evaluate(
        spec([NODE, '-e', 'process.exit(0)'], { cwd: 'link' }),
        context(),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'invalid-input' });
  });

  it('rejects an invalid spec and context at the boundary', async () => {
    await expect(
      validator().evaluate({ ...spec([NODE]), argv: [] }, context(), new AbortController().signal),
    ).rejects.toBeInstanceOf(PortError);
    await expect(
      validator().evaluate(
        spec([NODE, '-e', 'process.exit(0)']),
        { ...context(), worktreePath: 'relative' },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: 'invalid-input' });
  });
});
